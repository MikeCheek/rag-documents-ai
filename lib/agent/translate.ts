import { generateText } from "ai";
import { getAgentModel } from "@/lib/rag/clients";
import { openrouterLimiter } from "@/lib/rag/rate-limiter";
import { stripThink } from "@/lib/rag/think";
import { logApiCall } from "@/lib/rag/usage";
import type { AppSettings } from "@/types";

// A request in another language, translated to English for matching it
// against English text: tool names and descriptions in the tool catalog
// (lib/agent/tool-catalog.ts). The translation is only used for that
// matching and as a hint in the agent's prompt; the conversation keeps the
// user's words, and the answer stays in their language.

const TRANSLATE_PROMPT = `Translate the user's message into English. Keep names, places, dates, numbers, codes and part numbers exactly as written. Output only the translation, nothing else.`;
// A local server sharing its slots with other work can take tens of seconds
// to start answering even a short prompt (a translation measured at 50 s
// while an agent turn was running), so it gets longer.
const TRANSLATE_TIMEOUT_MS = 20_000;
const LOCAL_TRANSLATE_TIMEOUT_MS = 45_000;

/**
 * The English translation of `text`, or null when it can't be had (a
 * timeout, an error, an empty or overlong reply, twice). Thinking is off for
 * local models: a translation doesn't need it, and it would cost seconds.
 * One retry: in the agent task suite a translation failed on one run and
 * worked on the next, and without it the request can't be matched to tools.
 */
export async function translateToEnglish(text: string, settings: AppSettings, abortSignal?: AbortSignal): Promise<string | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const english = await translateOnce(text, settings, abortSignal);
    if (english !== null || abortSignal?.aborted) return english;
  }
  return null;
}

async function translateOnce(text: string, settings: AppSettings, abortSignal?: AbortSignal): Promise<string | null> {
  try {
    if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
    const timeout = AbortSignal.timeout(settings.localLlm ? LOCAL_TRANSLATE_TIMEOUT_MS : TRANSLATE_TIMEOUT_MS);
    const result = await generateText({
      model: getAgentModel(settings, { skipLocalThinking: true }),
      system: TRANSLATE_PROMPT,
      prompt: text,
      temperature: 0,
      telemetry: { functionId: "translate" },
      maxOutputTokens: 300,
      abortSignal: abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout,
    });
    logApiCall(settings.localLlm ? "local" : "openrouter", "translate", { tokensUsed: result.usage?.totalTokens });
    const english = stripThink(result.text).trim().replace(/^["“]|["”]$/g, "");
    if (!english || english.length > text.length * 4 + 200) {
      console.error(`Translating the request gave an unusable reply (${english ? `${english.length} characters` : "empty"}, finish reason ${result.finishReason}).`);
      return null;
    }
    return english;
  } catch (err) {
    if (!abortSignal?.aborted) console.error("Translating the request failed:", err);
    return null;
  }
}
