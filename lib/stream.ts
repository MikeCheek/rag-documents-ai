// Tiny helper for a server route to stream newline-delimited JSON "events"
// to the client, so the UI can show pipeline stages, partial tokens, and a
// final payload all over one HTTP response.

export type StreamEvent =
  | { type: "stage"; stage: string; detail?: string }
  | { type: "token"; content: string }
  | { type: "token_reset" }
  /** Agent mode: this turn's trace in Langfuse (lib/tracing.ts). */
  | { type: "trace"; url: string }
  | { type: "citation_check"; citationCheck: unknown }
  | { type: "sources"; sources: unknown[]; rerankMethod: string | null }
  | { type: "agent_step"; step: unknown }
  | { type: "web_sources"; webSources: unknown[] }
  | { type: "reasoning"; text: string }
  | { type: "retrieval_check"; retrievalCheck: unknown }
  | { type: "usage"; apiCallCount: number; durationMs: number }
  | { type: "document"; document: unknown }
  | { type: "chat"; chat: unknown }
  | { type: "context"; context: unknown }
  // messageId: the saved answer; followUps: ask /api/chats/[id]/follow-ups for it.
  | { type: "done"; messageId?: number; followUps?: boolean; energy?: { wh: number; co2g: number } | null }
  | { type: "error"; message: string };

export function createEventStream() {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
    cancel() {
      open = false;
    },
  });

  // Once the client disconnects (closed tab, navigated away) the stream is
  // cancelled and enqueue/close throw. Swallowing that lets the server
  // finish the turn and save it, so it's there when the chat is reopened,
  // instead of the error aborting it halfway through.
  let open = true;

  function send(event: StreamEvent) {
    if (!open) return;
    try {
      controllerRef?.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
    } catch {
      open = false;
    }
  }

  function close() {
    if (!open) return;
    open = false;
    try {
      controllerRef?.close();
    } catch {
      // Already closed or cancelled by the client.
    }
  }

  return { stream, send, close };
}
