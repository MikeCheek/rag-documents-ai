import { describe, expect, it } from "vitest";
import { localQueueLength, modelsUrl, resetLocalHealth, serializedLocalFetch } from "@/lib/rag/local-queue";

const SSE = { "content-type": "text/event-stream" };
const enc = new TextEncoder();

/** A streamed reply whose chunks are released one by one by `push`. */
function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  return {
    response: new Response(body, { headers: SSE }),
    push: (text: string) => controller.enqueue(enc.encode(text)),
    end: () => controller.close(),
  };
}

const delta = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
const exceeded = `data: ${JSON.stringify({ error: { code: 500, message: "Context size has been exceeded.", type: "server_error" } })}\n\n`;
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("serializedLocalFetch", () => {
  it("runs one request at a time and holds the lock until the stream ends", async () => {
    const first = controlledStream();
    const second = controlledStream();
    const started: string[] = [];
    const base = (async (input: RequestInfo | URL) => {
      started.push(String(input));
      return started.length === 1 ? first.response : second.response;
    }) as typeof fetch;
    const f = serializedLocalFetch(base, { retryDelayMs: 0 });

    first.push(delta("Hello"));
    const a = await f("a", { body: "{}" });
    const bPromise = f("b", { body: "{}" });
    await tick();
    expect(started).toEqual(["a"]);
    expect(localQueueLength()).toBe(2);

    first.push(delta(" world"));
    first.end();
    expect(await a.text()).toContain("world");
    await tick();
    expect(started).toEqual(["a", "b"]);

    second.push(delta("ok"));
    second.end();
    expect(await (await bPromise).text()).toContain("ok");
    await tick();
    expect(localQueueLength()).toBe(0);
  });

  it("retries once when the context error comes before any output", async () => {
    let calls = 0;
    const base = (async () => {
      calls++;
      return calls === 1
        ? new Response(exceeded, { headers: SSE })
        : new Response(delta("fine") + "data: [DONE]\n\n", { headers: SSE });
    }) as typeof fetch;
    const res = await serializedLocalFetch(base, { retryDelayMs: 0 })("x", { body: "{}" });
    expect(calls).toBe(2);
    expect(await res.text()).toContain("fine");
    expect(localQueueLength()).toBe(0);
  });

  it("passes the error on after one retry", async () => {
    let calls = 0;
    const base = (async () => {
      calls++;
      return new Response(exceeded, { headers: SSE });
    }) as typeof fetch;
    const res = await serializedLocalFetch(base, { retryDelayMs: 0 })("x", { body: "{}" });
    expect(calls).toBe(2);
    expect(await res.text()).toContain("Context size has been exceeded");
    expect(localQueueLength()).toBe(0);
  });

  it("doesn't retry once output has been sent", async () => {
    let calls = 0;
    const base = (async () => {
      calls++;
      return new Response(delta("partial") + exceeded, { headers: SSE });
    }) as typeof fetch;
    const res = await serializedLocalFetch(base, { retryDelayMs: 0 })("x", { body: "{}" });
    const text = await res.text();
    expect(calls).toBe(1);
    expect(text).toContain("partial");
    expect(text).toContain("exceeded");
  });

  it("retries a plain (non-streamed) context error", async () => {
    let calls = 0;
    const base = (async () => {
      calls++;
      return calls === 1
        ? new Response(JSON.stringify({ error: { message: "the request exceeds the available context size" } }), { status: 400 })
        : new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    }) as typeof fetch;
    const res = await serializedLocalFetch(base, { retryDelayMs: 0 })("x", { body: "{}" });
    expect(calls).toBe(2);
    expect(res.status).toBe(200);
    expect(localQueueLength()).toBe(1); // held until the caller reads the body
    expect(await res.text()).toContain("ok");
    expect(localQueueLength()).toBe(0);
  });

  it("frees the lock when a waiting request is aborted or the body is cancelled", async () => {
    const first = controlledStream();
    first.push(delta("a"));
    const base = (async () => first.response) as typeof fetch;
    const f = serializedLocalFetch(base, { retryDelayMs: 0 });
    const a = await f("a", { body: "{}" });

    const controller = new AbortController();
    const waiting = f("b", { body: "{}", signal: controller.signal });
    await tick();
    controller.abort();
    await expect(waiting).rejects.toBeDefined();
    expect(localQueueLength()).toBe(1);

    await a.body!.cancel();
    expect(localQueueLength()).toBe(0);
  });

  it("frees the lock when the request itself fails", async () => {
    const base = (async () => { throw new Error("connection refused"); }) as typeof fetch;
    await expect(serializedLocalFetch(base)("x", { body: "{}" })).rejects.toThrow("connection refused");
    expect(localQueueLength()).toBe(0);
  });
});

describe("health check", () => {
  const CHAT = "http://host.docker.internal:3500/v1/chat/completions";

  it("finds the models route next to the request", () => {
    expect(modelsUrl(CHAT)).toBe("http://host.docker.internal:3500/v1/models");
    expect(modelsUrl("http://localhost:8080/v1/embeddings")).toBe("http://localhost:8080/v1/models");
    expect(modelsUrl("http://localhost:8080/other")).toBeNull();
    expect(modelsUrl("not a url")).toBeNull();
  });

  it("checks once, then trusts the answer for a while", async () => {
    resetLocalHealth();
    const urls: string[] = [];
    const base = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("{}", { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const f = serializedLocalFetch(base, { healthCheck: true });
    await (await f(CHAT, { body: "{}" })).text();
    await (await f(CHAT, { body: "{}" })).text();
    expect(urls).toEqual([
      "http://host.docker.internal:3500/v1/models",
      CHAT,
      CHAT,
    ]);
  });

  it("answers 'not responding' within the time limit and frees the lock", async () => {
    resetLocalHealth();
    let sent = 0;
    const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/models")) {
        // A stuck server: never answers, until the check gives up.
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
      }
      sent++;
      return new Response("{}");
    }) as typeof fetch;
    const f = serializedLocalFetch(base, { healthCheck: true, healthTimeoutMs: 50 });
    const res = await f(CHAT, { body: "{}" });
    expect(res.status).toBe(503);
    expect((await res.json()).error.message).toMatch(/didn't answer within/);
    expect(sent).toBe(0);
    expect(localQueueLength()).toBe(0);
  });

  it("says when the server is still loading the model", async () => {
    resetLocalHealth();
    const base = (async () => new Response("Loading model", { status: 503 })) as typeof fetch;
    const res = await serializedLocalFetch(base, { healthCheck: true })(CHAT, { body: "{}" });
    expect((await res.json()).error.message).toMatch(/still loading the model/);
  });

  it("lets the request start a model that was stopped while idle (Local AI Lab's 409)", async () => {
    resetLocalHealth();
    const urls: string[] = [];
    const base = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return String(input).endsWith("/models")
        ? new Response('{"error":"Start the language model first"}', { status: 409 })
        : new Response("{}");
    }) as typeof fetch;
    const f = serializedLocalFetch(base, { healthCheck: true });
    const first = await f(CHAT, { body: "{}" });
    expect(first.status).toBe(200);
    await first.text();
    await (await f(CHAT, { body: "{}" })).text();
    // Checked again next time: a 409 isn't trusted for later.
    expect(urls.filter((u) => u.endsWith("/models"))).toHaveLength(2);
  });

  it("reports a server that can't be reached", async () => {
    resetLocalHealth();
    const base = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    const res = await serializedLocalFetch(base, { healthCheck: true })(CHAT, { body: "{}" });
    expect(res.status).toBe(503);
    expect((await res.json()).error.message).toMatch(/couldn't be reached/);
  });
});
