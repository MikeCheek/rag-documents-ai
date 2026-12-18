// One request at a time to the local model server.
//
// llama-server splits one KV cache across its parallel slots, so two
// requests running together can each run out of room ("Context size has
// been exceeded") even though each prompt fits the window on its own. The
// app sizes every prompt for the whole window, so it sends local requests
// one after another: a chat turn, a background summary and a follow-up
// question wait for each other instead of colliding.
//
// The lock is held until the response body has been read to the end (or
// cancelled), because the server keeps working while it streams. The
// background worker runs in the same process (instrumentation.ts), so one
// in-memory queue covers every caller.
//
// The same wrapper retries once when the server reports that error before
// sending any output: a request from outside the app (another program on
// the same server) can still take the room.
//
// Before a request is sent, a quick health check (GET …/models, answered by
// the model server itself) confirms the server is there. A server that is
// down, restarting or stuck otherwise shows up only as a timeout minutes
// later; with the check the caller gets "not responding" within seconds.
// A passing check is trusted for a short while, so busy chats don't pay
// for it on every request.

/** Longest a single request may hold the lock, so a body nobody reads can't block the rest. */
const MAX_HOLD_MS = 10 * 60_000;
/** Pause before the one retry, so whatever filled the cache can finish. */
const RETRY_DELAY_MS = 1_500;

/** How long the health check may take. */
const HEALTH_TIMEOUT_MS = 8_000;
/** How long a passing health check is trusted. */
const HEALTH_TTL_MS = 20_000;

const CONTEXT_EXCEEDED = /context size has been exceeded|exceed_context_size|exceeds? the available context size/i;

type Waiter = { grant: () => void; signal?: AbortSignal | null };
type QueueState = { busy: boolean; waiting: Waiter[] };

// Kept on globalThis, not in module variables: Next.js bundles
// instrumentation.ts (which starts the worker) separately from the route
// handlers, so each bundle gets its own copy of this module. A module-level
// queue would let a background summary and a chat answer run together.
const STATE_KEY = Symbol.for("reading-room.local-llm-queue");
const state: QueueState = ((globalThis as Record<symbol, unknown>)[STATE_KEY] as QueueState | undefined)
  ?? ((globalThis as Record<symbol, unknown>)[STATE_KEY] = { busy: false, waiting: [] } as QueueState);
const waiting = state.waiting;

function next() {
  const waiter = waiting.shift();
  if (waiter) waiter.grant();
  else state.busy = false;
}

/** Waits for the lock. Returns its release function (safe to call twice). */
function acquire(signal?: AbortSignal | null): Promise<() => void> {
  return new Promise((resolve, reject) => {
    let released = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      if (released) return;
      released = true;
      if (timer) clearTimeout(timer);
      next();
    };
    const grant = () => {
      signal?.removeEventListener("abort", onAbort);
      timer = setTimeout(release, MAX_HOLD_MS);
      timer.unref?.();
      resolve(release);
    };
    const waiter: Waiter = { grant, signal };
    function onAbort() {
      const i = waiting.indexOf(waiter);
      if (i !== -1) waiting.splice(i, 1);
      reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    }
    if (signal?.aborted) return onAbort();
    if (!state.busy) {
      state.busy = true;
      grant();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    waiting.push(waiter);
    console.info(`Local model busy: request queued (${waiting.length} waiting).`);
  });
}

/** How many requests are waiting for the local model (for tests and logs). */
export function localQueueLength(): number {
  return waiting.length + (state.busy ? 1 : 0);
}

/** A response whose body releases the lock when it ends, fails or is cancelled. */
function releasingResponse(res: Response, prefix: Uint8Array[], reader: ReadableStreamDefaultReader<Uint8Array> | null, release: () => void): Response {
  if (!reader) {
    if (!res.body) {
      release();
      return res;
    }
    reader = res.body.getReader();
  }
  const queued = [...prefix];
  const source = reader;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const head = queued.shift();
      if (head) return controller.enqueue(head);
      try {
        const { done, value } = await source.read();
        if (done) {
          release();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        release();
        controller.error(error);
      }
    },
    cancel(reason) {
      release();
      return source.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** True when a streamed `data:` line carries model output (text, reasoning or a tool call). */
function hasOutput(line: string): boolean {
  if (!line.startsWith("data:")) return false;
  const data = line.slice(5).trim();
  if (!data || data === "[DONE]") return false;
  try {
    const parsed = JSON.parse(data) as { choices?: { delta?: Record<string, unknown> }[] };
    const delta = parsed.choices?.[0]?.delta;
    if (!delta) return false;
    return ["content", "reasoning_content", "reasoning", "tool_calls"].some((key) => {
      const value = delta[key];
      return Array.isArray(value) ? value.length > 0 : typeof value === "string" && value.length > 0;
    });
  } catch {
    return false;
  }
}

type Peek =
  | { kind: "exceeded" }
  | { kind: "pass"; prefix: Uint8Array[]; reader: ReadableStreamDefaultReader<Uint8Array> };

/**
 * Reads a streamed reply until the first output or an error. Nothing has
 * reached the caller yet, so a context error found here can be retried.
 */
async function peekStream(body: ReadableStream<Uint8Array>): Promise<Peek> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const prefix: Uint8Array[] = [];
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { kind: "pass", prefix, reader };
    prefix.push(value);
    text += decoder.decode(value, { stream: true });
    const lines = text.split("\n");
    text = lines.pop() ?? "";
    for (const line of lines) {
      if (CONTEXT_EXCEEDED.test(line)) {
        await reader.cancel().catch(() => {});
        return { kind: "exceeded" };
      }
      if (hasOutput(line)) return { kind: "pass", prefix, reader };
    }
  }
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

/** The OpenAI-compatible models route next to a request's URL (…/v1/chat/completions → …/v1/models). */
export function modelsUrl(input: RequestInfo | URL): string | null {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const url = new URL(raw);
    const at = url.pathname.search(/\/(?:chat\/completions|completions|embeddings|responses)\/?$/);
    if (at === -1) return null;
    url.pathname = `${url.pathname.slice(0, at)}/models`;
    url.search = "";
    return url.href;
  } catch {
    return null;
  }
}

type Health = { checkedAt: number; url: string };
const HEALTH_KEY = Symbol.for("reading-room.local-llm-health");
const healthState: { last: Health | null } = ((globalThis as Record<symbol, unknown>)[HEALTH_KEY] as { last: Health | null } | undefined)
  ?? ((globalThis as Record<symbol, unknown>)[HEALTH_KEY] = { last: null });

/** Forgets the last passing health check (for tests). */
export function resetLocalHealth() {
  healthState.last = null;
}

function unavailable(message: string): Response {
  console.warn(`Local model: ${message}`);
  return new Response(JSON.stringify({ error: { code: 503, message, type: "local_model_unavailable" } }), {
    status: 503,
    headers: { "content-type": "application/json" },
  });
}

/** Null when the server answered its health check, otherwise the response to give the caller. */
async function checkHealth(base: typeof fetch, input: RequestInfo | URL, signal: AbortSignal | null | undefined, timeoutMs: number): Promise<Response | null> {
  const url = modelsUrl(input);
  if (!url) return null;
  const last = healthState.last;
  if (last && last.url === url && Date.now() - last.checkedAt < HEALTH_TTL_MS) return null;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const where = new URL(url).host;
  try {
    const res = await base(url, { method: "GET", signal: combined });
    await res.body?.cancel().catch(() => {});
    if (res.ok) {
      healthState.last = { checkedAt: Date.now(), url };
      return null;
    }
    // Local AI Lab stops an idle model and starts it again on the next
    // request that sends something; a GET like this one never starts it and
    // gets 409 "Start the language model first". The server answered, so
    // the request goes ahead (and starts the model), without trusting the
    // check for later.
    if (res.status === 409) return null;
    if (res.status === 503) return unavailable(`The local model server at ${where} is still loading the model. Try again in a minute.`);
    return unavailable(`The local model server at ${where} answered its health check with HTTP ${res.status}. Check that Local AI Lab is running and has a model loaded.`);
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = timeout.aborted ? `didn't answer within ${Math.round(timeoutMs / 1000)} s` : "couldn't be reached";
    return unavailable(`The local model server at ${where} ${reason}. Check that Local AI Lab is running, or restart it.`);
  }
}

export type LocalQueueOptions = {
  retryDelayMs?: number;
  /**
   * Called once per request with how long it held the server (from being
   * sent until its reply was read to the end), for the energy profile.
   * `context` is what captureContext returned when the request was made.
   */
  onBusy?: (ms: number, context: unknown) => void;
  captureContext?: () => unknown;
  /** Check the server is answering before each request (cached briefly). Off unless asked for. */
  healthCheck?: boolean;
  healthTimeoutMs?: number;
};

/**
 * Wraps a fetch so local model requests run one at a time, and a reply
 * that fails with a context error before any output is tried once more.
 */
export function serializedLocalFetch(base: typeof fetch, options: LocalQueueOptions = {}): typeof fetch {
  const retryDelay = options.retryDelayMs ?? RETRY_DELAY_MS;
  return async (input, init) => {
    const signal = init?.signal;
    const context = options.captureContext?.();
    const releaseLock = await acquire(signal);
    // Busy time starts after the health check: only model work counts.
    let sentAt = 0;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseLock();
      if (sentAt && options.onBusy) {
        try {
          options.onBusy(Date.now() - sentAt, context);
        } catch (err) {
          console.error("Local model: busy-time callback failed:", err);
        }
      }
    };
    // Only a request body that can be sent again (the SDKs send JSON strings).
    const canRetry = init?.body == null || typeof init.body === "string";
    try {
      if (options.healthCheck) {
        const down = await checkHealth(base, input, signal, options.healthTimeoutMs ?? HEALTH_TIMEOUT_MS);
        if (down) {
          healthState.last = null;
          release();
          return down;
        }
      }
      sentAt = Date.now();
      for (let attempt = 0; ; attempt++) {
        const last = attempt > 0 || !canRetry;
        const res = await base(input, init);
        const streamed = (res.headers.get("content-type") ?? "").includes("event-stream");

        if (streamed && res.body) {
          const peek = await peekStream(res.body);
          if (peek.kind === "exceeded" && !last) {
            console.warn("Local model: context size exceeded before any output; retrying once.");
            await sleep(retryDelay, signal);
            continue;
          }
          if (peek.kind === "exceeded") {
            // Out of retries: hand the caller the same error the server sent.
            release();
            return new Response(
              `data: ${JSON.stringify({ error: { code: 500, message: "Context size has been exceeded.", type: "server_error" } })}\n\n`,
              { status: res.status, statusText: res.statusText, headers: res.headers },
            );
          }
          return releasingResponse(res, peek.prefix, peek.reader, release);
        }

        if (!res.ok && !last) {
          const text = await res.text();
          if (CONTEXT_EXCEEDED.test(text)) {
            console.warn("Local model: context size exceeded; retrying once.");
            await sleep(retryDelay, signal);
            continue;
          }
          release();
          return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
        }
        return releasingResponse(res, [], null, release);
      }
    } catch (error) {
      release();
      throw error;
    }
  };
}
