import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";
import { getLocalLlmClient } from "@/lib/rag/clients";
import { parseLocalLlm } from "@/lib/rag/local-llm";
import { readJson } from "@/lib/http/read-json";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const raw = await readJson(req);
  if (raw instanceof Response) return raw;
  let config;
  try {
    config = parseLocalLlm(raw);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }

  const signal = AbortSignal.timeout(30_000);
  try {
    const stream = await getLocalLlmClient(config).chat.completions.create({
      model: config.model,
      messages: [{ role: "user", content: "Reply with OK." }],
      max_tokens: 32,
      stream: true,
    }, { signal, maxRetries: 0 });

    for await (const chunk of stream) {
      // A reasoning model can spend the entire short probe generating reasoning.
      const delta = chunk.choices[0]?.delta as (OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & {
        reasoning?: unknown;
        reasoning_content?: unknown;
      }) | undefined;
      if ([delta?.content, delta?.reasoning, delta?.reasoning_content].some(text => typeof text === "string" && text.trim())) {
        return NextResponse.json({ ok: true });
      }
    }

    return NextResponse.json({ error: "The server responded without streaming any reply text." }, { status: 502 });
  } catch (err) {
    if (signal.aborted) {
      return NextResponse.json({ error: "The model did not respond within 30 seconds." }, { status: 504 });
    }
    if (err instanceof OpenAI.APIError && err.status) {
      return NextResponse.json({
        error: `The server returned HTTP ${err.status}. Check the API base URL, model ID, and server authentication.`,
      }, { status: 502 });
    }
    const { hostname, host } = new URL(config.baseUrl);
    const dockerHint = ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
      ? " If the app runs in Docker and the model runs on your PC, use host.docker.internal."
      : "";
    return NextResponse.json({ error: `Could not connect to ${host}.${dockerHint}` }, { status: 502 });
  }
}
