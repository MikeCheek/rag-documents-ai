import { getLlmClient } from "./clients";
import { stripThink } from "./think";
import type { AppSettings } from "@/types";
import { logApiCall } from "./usage";
import { parseQueryLines } from "./decompose";

const SYSTEM_PROMPT = `You are part of a RAG (Retrieval-Augmented Generation) system. Rewrite the user's message into a short, self-contained search query optimized for retrieving relevant passages from a document knowledge base.

Guidelines:
1. Resolve pronouns and references using the conversation so the query stands alone.
2. Remove filler words; keep key concepts, entities, and technical terms.
3. Keep it concise (usually under 20 words).
4. Preserve the original intent.
5. If the message asks about two or three clearly distinct things (a comparison such as "GANs vs VAEs", or several separate questions), write one query per thing, one per line, at most 3. Otherwise write a single line.

Output only the query or queries, nothing else.`;

export async function getOptimizedQuery(
  query: string,
  history: { role: "user" | "assistant"; content: string }[] = [],
  summary: string | null | undefined,
  settings: AppSettings,
  abortSignal?: AbortSignal
): Promise<string[]> {
  const llm = getLlmClient(settings);

  const recentHistory = history.slice(-4);
  const systemPrompt = summary
    ? `${SYSTEM_PROMPT}\n\nEarlier conversation summary, for context:\n${summary}`
    : SYSTEM_PROMPT;

  const response = await llm.chat.completions.create(
    {
      model: settings.localLlm?.model ?? settings.openrouterModel,
      messages: [
        { role: "system", content: systemPrompt },
        ...recentHistory.map((m) => ({ role: m.role, content: m.content })),
        { role: "user", content: query },
      ],
      temperature: 0.2,
    },
    { signal: abortSignal }
  );

  logApiCall(settings.localLlm ? "local" : "openrouter", "optimize_query", {
    tokensUsed: response.usage?.total_tokens,
  });

  // One line per query; several when the question is about distinct things.
  const lines = parseQueryLines(stripThink(response.choices[0]?.message?.content ?? ""));
  return lines.length ? lines : [query];
}
