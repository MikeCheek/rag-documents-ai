// Two or three questions the user might ask next, shown as buttons under
// an answer. One short model call after the answer is complete, so the
// answer itself is never delayed. Written in the question's language and
// aimed at what the cited documents can answer.

import { getLlmClient } from "./clients";
import { openrouterLimiter } from "./rate-limiter";
import { logApiCall } from "./usage";
import { stripThink } from "./think";
import type { AppSettings } from "@/types";

const MAX_FOLLOW_UPS = 3;
const ANSWER_CHARS = 3_000;

const PROMPT = `Suggest the questions the user is most likely to ask next, after the answer below.

Rules:
- Exactly 3 questions, one per line, nothing else: no numbering, no quotes, no introduction.
- Each under 15 words, specific to this conversation, and different from the question already asked.
- Prefer questions the listed documents can answer: going deeper, a related detail, a comparison, a practical consequence.
- Write them in the same language as the user's question.`;

export async function generateFollowUps(
  input: { question: string; answer: string; documents: string[] },
  settings: AppSettings,
  abortSignal?: AbortSignal
): Promise<string[]> {
  if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
  const documents = input.documents.length
    ? `Documents the answer used: ${[...new Set(input.documents)].slice(0, 8).join("; ")}\n\n`
    : "";
  const response = await getLlmClient(settings).chat.completions.create(
    {
      model: settings.localLlm?.model ?? settings.openrouterModel,
      temperature: 0.5,
      max_tokens: 800, // room for a reasoning model's thinking before the list
      messages: [
        { role: "system", content: PROMPT },
        {
          role: "user",
          content: `${documents}User's question: ${input.question}\n\nAnswer:\n${input.answer.slice(0, ANSWER_CHARS)}`,
        },
      ],
    },
    { signal: abortSignal }
  );
  logApiCall(settings.localLlm ? "local" : "openrouter", "follow_ups", { tokensUsed: response.usage?.total_tokens });
  return parseFollowUps(stripThink(response.choices[0]?.message?.content ?? ""), input.question);
}

/** The model's reply as questions: list markers and quotes removed, duplicates and the original dropped. */
export function parseFollowUps(reply: string, question: string): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const seen = new Set([norm(question)]);
  const out: string[] = [];
  for (const raw of reply.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:(?:[-*•]|\d+[.)]|Q\d*[:.)])\s*)+/i, "")
      .replace(/^["'“”«»]+|["'“”«»]+$/g, "")
      .replace(/\*\*/g, "")
      .trim();
    if (line.length < 8 || line.length > 160 || line.endsWith(":")) continue;
    const key = norm(line);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(/[?？]$/.test(line) ? line : `${line}?`);
    if (out.length === MAX_FOLLOW_UPS) break;
  }
  return out;
}
