// Images, turned into text: a vision model on OpenRouter describes them,
// and OCR (lib/rag/ocr.ts) reads any text in them. The rest of the app
// works with that text, so any answering model can use an image, local
// ones included, and an image on the Shelf is searchable like a document.
//
// The vision model is a setting (Method > General), on OpenRouter even
// when answers come from a local model: local models here don't read
// images. Without an OpenRouter key, Shelf images get OCR only.

import { DEFAULT_VISION_MODEL, FREE_VISION_MODELS } from "./vision-models";
import { getOpenRouter } from "./clients";
import { openrouterLimiter } from "./rate-limiter";
import { logApiCall } from "./usage";
import { stripThink } from "./think";
import type { AppSettings } from "@/types";

export { DEFAULT_VISION_MODEL, FREE_VISION_MODELS };

/** Busy, overloaded or gone: worth trying another model. */
function shouldTryAnother(err: any): boolean {
  const status = Number(err?.status ?? err?.code);
  return status === 429 || status === 404 || status >= 500;
}
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** The image's MIME type from its extension or claimed type, or null if it isn't a supported image. */
export function imageMimeType(fileName: string, mimeType = ""): string | null {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (IMAGE_TYPES[ext]) return IMAGE_TYPES[ext];
  return Object.values(IMAGE_TYPES).includes(mimeType) ? mimeType : null;
}

export function visionAvailable(): boolean {
  return !!process.env.OPENROUTER_API_KEY;
}

const SHELF_PROMPT = `Describe this image so it can be found and used later by text search alone. Write in English unless the image's text is mostly in another language, then use that language.

Cover, as plain prose:
- what it is (photo, diagram, chart, screenshot, scan, slide...) and its subject;
- everything it shows that someone might ask about: objects, people's actions (never identify real people by name from their face), labels, numbers, axes and trends of charts, the steps of a diagram;
- any text in it, quoted exactly.

No introduction, no guessing beyond what's visible.`;

const QUESTION_PROMPT = `The user attached this image to a question. Describe what the image shows in enough detail for another assistant, who can't see it, to answer the question: quote any text exactly, give numbers, labels and chart values, and describe what's relevant to the question first. Never identify real people by name from their face. Don't answer the question yourself; describe.`;

/** A description of the image, for the Shelf (purpose "shelf") or for one question. */
export async function describeImage(
  image: Buffer,
  mimeType: string,
  purpose: { kind: "shelf"; fileName: string } | { kind: "question"; question: string },
  settings: Pick<AppSettings, "visionModel" | "openrouterPerMinuteCap">,
  abortSignal?: AbortSignal
): Promise<string> {
  const chosen = settings.visionModel || DEFAULT_VISION_MODEL;
  // A paid model the user picked is used alone; a free one falls back to the others.
  const models = chosen.endsWith(":free") ? [chosen, ...FREE_VISION_MODELS.filter((m) => m !== chosen)] : [chosen];
  let lastError: unknown;
  for (const model of models) {
    try {
      return await describeWith(model, image, mimeType, purpose, settings, abortSignal);
    } catch (err) {
      if (abortSignal?.aborted || !shouldTryAnother(err)) throw err;
      console.warn(`Vision model ${model} unavailable (${(err as any)?.status}); trying the next one.`);
      lastError = err;
    }
  }
  throw lastError;
}

async function describeWith(
  model: string,
  image: Buffer,
  mimeType: string,
  purpose: { kind: "shelf"; fileName: string } | { kind: "question"; question: string },
  settings: Pick<AppSettings, "openrouterPerMinuteCap">,
  abortSignal?: AbortSignal
): Promise<string> {
  await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
  const response = await getOpenRouter().chat.completions.create(
    {
      model,
      temperature: 0.2,
      // Room for models that reason before describing, which they're asked to keep short.
      max_tokens: 4_000,
      // OpenRouter's reasoning control; ignored by models that don't reason.
      ...({ reasoning: { effort: "low" } } as object),
      messages: [
        { role: "system", content: purpose.kind === "shelf" ? SHELF_PROMPT : QUESTION_PROMPT },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: purpose.kind === "shelf" ? `File name: ${purpose.fileName}` : `The user's question: ${purpose.question}`,
            },
            { type: "image_url", image_url: { url: `data:${mimeType};base64,${image.toString("base64")}` } },
          ],
        },
      ],
    },
    { signal: abortSignal }
  );
  logApiCall("openrouter", "describe_image", { tokensUsed: response.usage?.total_tokens });
  const text = stripThink(response.choices[0]?.message?.content ?? "").trim();
  if (!text) {
    // Counted like an outage, so the next model gets a try.
    throw Object.assign(new Error(`The vision model (${model}) returned no description.`), { status: 502 });
  }
  return text;
}

/** OCR of an image file (no PDF rendering involved). */
export async function ocrImage(image: Buffer): Promise<string> {
  const { ocrLanguages, languageDataDir } = await import("./ocr");
  const languages = ocrLanguages();
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker(languages, 1, {
    langPath: await languageDataDir(languages),
    cacheMethod: "none",
    gzip: true,
    errorHandler: () => {},
  });
  try {
    const { data } = await worker.recognize(image);
    return data.text.trim();
  } finally {
    await worker.terminate();
  }
}

/** The text an image on the Shelf is indexed by: its description and the text OCR found. */
export function imageDocumentText(description: string | null, ocrText: string): string {
  const parts: string[] = [];
  if (description) parts.push(`Image description:\n${description.trim()}`);
  const ocr = ocrText.replace(/[ \t]+\n/g, "\n").trim();
  // OCR on a photo often finds a few stray characters: only keep real text.
  if (ocr.replace(/[^\p{L}\p{N}]/gu, "").length >= 12) parts.push(`Text in the image (OCR):\n${ocr}`);
  return parts.join("\n\n");
}

/** A question with its attached image's description, as the models see it. */
export function withAttachment(text: string, attachment: { name: string; description: string } | null | undefined): string {
  if (!attachment?.description) return text;
  return `${text}\n\n[Attached image "${attachment.name}": ${attachment.description}]`;
}

/** The image sent with a chat question, checked; null if none, a string if it's unusable. */
export function parseChatImage(raw: unknown): { name: string; mimeType: string; data: Buffer } | null | string {
  if (raw == null) return null;
  const r = raw as { name?: unknown; mimeType?: unknown; data?: unknown };
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : "image";
  const mimeType = imageMimeType(name, typeof r.mimeType === "string" ? r.mimeType : "");
  if (!mimeType) return "Attach a PNG, JPG or WebP image.";
  if (typeof r.data !== "string" || !r.data) return "The attached image is empty.";
  const data = Buffer.from(r.data.replace(/^data:[^,]*,/, ""), "base64");
  if (data.length === 0) return "The attached image is empty.";
  if (data.length > MAX_IMAGE_BYTES) return `The attached image is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`;
  return { name, mimeType, data };
}
