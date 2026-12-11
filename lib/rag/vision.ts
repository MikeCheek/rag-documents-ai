// Images, turned into text: a vision model on OpenRouter describes them,
// and OCR (lib/rag/ocr.ts) reads any text in them. The rest of the app
// works with that text, so any answering model can use an image, local
// ones included, and an image on the Shelf is searchable like a document.
//
// The vision model is a setting (Method > General), on OpenRouter even
// when answers come from a local model: local models here don't read
// images. Without an OpenRouter key, Shelf images get OCR only.

import OpenAI from "openai";
import { and, eq, gte, sql } from "drizzle-orm";
import { getDb, apiCallsTable } from "@/db";
import { reachableUrl } from "./local-url";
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

const FIGURE_PROMPT = `This image is a figure, photo, chart or diagram from a document. Describe it so it can be found later by text search alone and an assistant who can't see it can say what it shows. Write in the document's language if its text isn't English.

Cover, as plain prose:
- what kind of image it is and its subject;
- what it shows: labels, numbers, axes and trends of charts, the parts and steps of a diagram, table contents;
- any text in it, quoted exactly.

No introduction, no guessing beyond what's visible. If it's only a logo, an icon, a decoration or a blank area, reply with just: DECORATIVE`;

export type ImagePurpose =
  | { kind: "shelf"; fileName: string }
  | { kind: "question"; question: string }
  | { kind: "figure"; documentName: string; page: number | null };

function promptFor(purpose: ImagePurpose): { system: string; text: string } {
  if (purpose.kind === "shelf") return { system: SHELF_PROMPT, text: `File name: ${purpose.fileName}` };
  if (purpose.kind === "question") return { system: QUESTION_PROMPT, text: `The user's question: ${purpose.question}` };
  return {
    system: FIGURE_PROMPT,
    text: `From the document "${purpose.documentName}"${purpose.page ? `, page ${purpose.page}` : ""}.`,
  };
}

// --- Cloud first, the local model when the cloud can't -------------------

/** Why the cloud vision models can't be used right now, and until when. */
export type CloudVisionState =
  | { ok: true }
  | { ok: false; reason: "no_key" | "daily_limit" | "busy"; until: Date | null };

const BUSY_BACKOFF_MS = 10 * 60_000;
let cloudBusyUntil = 0;

/** Remembers that every free vision model refused, so the next images go local for a while. */
function markCloudBusy() {
  cloudBusyUntil = Date.now() + BUSY_BACKOFF_MS;
}

export async function cloudVisionState(settings: Pick<AppSettings, "openrouterDailyCap">): Promise<CloudVisionState> {
  if (!visionAvailable()) return { ok: false, reason: "no_key", until: null };
  // OpenRouter's free-model allowance is per day, counted here like the Ledger does.
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [row] = await getDb()
    .select({ calls: sql<number>`coalesce(sum(${apiCallsTable.count}), 0)`.mapWith(Number) })
    .from(apiCallsTable)
    .where(and(eq(apiCallsTable.provider, "openrouter"), gte(apiCallsTable.createdAt, startOfToday)));
  if (settings.openrouterDailyCap > 0 && (row?.calls ?? 0) >= settings.openrouterDailyCap) {
    return { ok: false, reason: "daily_limit", until: new Date(startOfToday.getTime() + 24 * 3600_000) };
  }
  if (Date.now() < cloudBusyUntil) return { ok: false, reason: "busy", until: new Date(cloudBusyUntil) };
  return { ok: true };
}

let localCache: { at: number; key: string; url: string | null } | null = null;

/**
 * The local vision model's API, if there is one: LOCAL_VISION_URL, or Local
 * AI Lab's /vision/v1 when the language model is a Lab that has one.
 */
export async function localVisionUrl(settings: Pick<AppSettings, "localLlm">): Promise<string | null> {
  if (process.env.LOCAL_VISION_URL) return process.env.LOCAL_VISION_URL.replace(/\/$/, "");
  if (!settings.localLlm) return null;
  const root = reachableUrl(settings.localLlm.baseUrl).replace(/\/v1\/?$/, "");
  if (localCache && localCache.key === root && Date.now() - localCache.at < 60_000) return localCache.url;
  let url: string | null = null;
  try {
    const res = await fetch(`${root}/api/status`, { signal: AbortSignal.timeout(5_000), redirect: "error" });
    const status = res.ok ? await res.json() : null;
    if (status?.vision && typeof status.vision.state === "string") url = `${root}/vision/v1`;
  } catch {
    url = null;
  }
  localCache = { at: Date.now(), key: root, url };
  return url;
}

export type ImageDescription = { text: string; via: "cloud" | "local"; model: string };

/**
 * Describes an image: with the cloud vision model when it can, otherwise
 * with the local one (slow: minutes on the CPU). `onLocal` is told before a
 * local description starts, with why the cloud wasn't used.
 */
export async function describeImage(
  image: Buffer,
  mimeType: string,
  purpose: ImagePurpose,
  settings: AppSettings,
  abortSignal?: AbortSignal,
  options: { localOnly?: boolean; onLocal?: (cloud: CloudVisionState) => void } = {}
): Promise<ImageDescription> {
  let cloud: CloudVisionState = options.localOnly ? { ok: false, reason: "busy", until: null } : await cloudVisionState(settings);
  let cloudError: unknown = null;
  if (cloud.ok) {
    try {
      return await describeWithCloud(image, mimeType, purpose, settings, abortSignal);
    } catch (err) {
      if (abortSignal?.aborted || !shouldTryAnother(err)) throw err;
      markCloudBusy();
      cloudError = err;
      cloud = { ok: false, reason: "busy", until: new Date(cloudBusyUntil) };
    }
  }
  const local = await localVisionUrl(settings);
  if (!local) {
    throw cloudError ?? Object.assign(new Error(cloudLimitMessage(cloud)), { status: 503, cloud });
  }
  options.onLocal?.(cloud);
  return describeWithLocal(local, image, mimeType, purpose, abortSignal);
}

/** "until 01:00" in plain words, for messages. */
export function cloudLimitMessage(cloud: CloudVisionState, timeZone?: string | null): string {
  if (cloud.ok) return "";
  const until = cloud.until
    ? cloud.until.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) })
    : null;
  if (cloud.reason === "no_key") return "Images need an OpenRouter key (OPENROUTER_API_KEY) or a local vision model.";
  if (cloud.reason === "daily_limit") return `The cloud image limit for today is reached${until ? ` until ${until}` : ""}.`;
  return `The free cloud vision models are busy${until ? ` (trying again after ${until})` : ""}.`;
}

async function describeWithLocal(
  baseURL: string,
  image: Buffer,
  mimeType: string,
  purpose: ImagePurpose,
  abortSignal?: AbortSignal
): Promise<ImageDescription> {
  const { system, text } = promptFor(purpose);
  const client = new OpenAI({
    baseURL,
    apiKey: process.env.LOCAL_LLM_API_KEY || "local",
    // On the CPU: about 1.5 minutes to read the image, then a few words a second.
    timeout: 20 * 60_000,
    maxRetries: 0,
  });
  const response = await client.chat.completions.create(
    {
      model: "vision",
      temperature: 0.2,
      max_tokens: 1_200,
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: [
            { type: "text", text },
            { type: "image_url", image_url: { url: `data:${mimeType};base64,${image.toString("base64")}` } },
          ],
        },
      ],
    },
    { signal: abortSignal }
  );
  logApiCall("local", "describe_image", { tokensUsed: response.usage?.total_tokens });
  const out = stripThink(response.choices[0]?.message?.content ?? "").trim();
  if (!out) throw new Error("The local vision model returned no description.");
  return { text: out, via: "local", model: response.model || "local vision model" };
}

async function describeWithCloud(
  image: Buffer,
  mimeType: string,
  purpose: ImagePurpose,
  settings: Pick<AppSettings, "visionModel" | "openrouterPerMinuteCap">,
  abortSignal?: AbortSignal
): Promise<ImageDescription> {
  const chosen = settings.visionModel || DEFAULT_VISION_MODEL;
  // A paid model the user picked is used alone; a free one falls back to the others.
  const models = chosen.endsWith(":free") ? [chosen, ...FREE_VISION_MODELS.filter((m) => m !== chosen)] : [chosen];
  let lastError: unknown;
  for (const model of models) {
    try {
      return { text: await describeWith(model, image, mimeType, purpose, settings, abortSignal), via: "cloud", model };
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
  purpose: ImagePurpose,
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
        { role: "system", content: promptFor(purpose).system },
        {
          role: "user",
          content: [
            { type: "text", text: promptFor(purpose).text },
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
