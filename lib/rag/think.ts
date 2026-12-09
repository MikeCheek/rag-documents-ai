// Reasoning models served locally (Qwen3, DeepSeek-R1, gpt-oss via
// llama.cpp) send their thinking in one of two ways, neither of which the
// OpenRouter SDK reads:
//  - a `reasoning_content` field on each streamed delta (llama.cpp's
//    default --reasoning-format), where OpenRouter uses `reasoning`;
//  - <think>…</think> tags inside the answer text itself, which would
//    otherwise show up in the answer and be saved as part of it.
// This module handles both: it strips tags from plain replies, and
// rewrites the streamed field so the agent sees the reasoning.

const OPEN = "<think>";
const CLOSE = "</think>";

/** A reply with any <think>…</think> blocks (and an unclosed one) removed. */
export function stripThink(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    // Some templates open the block in the prompt, so only "</think>" appears.
    .replace(/^[\s\S]*?<\/think>/i, "")
    .trim();
}

/**
 * Streams a reply's text with <think>…</think> removed, even when a tag is
 * split across chunks. `push` returns the visible text to emit now;
 * `reasoning` collects what was inside the tags.
 */
export function createThinkFilter() {
  let buffer = "";
  let inside = false;
  let reasoning = "";
  let seenVisible = false;

  function push(chunk: string): string {
    buffer += chunk;
    let out = "";
    for (;;) {
      if (inside) {
        const end = buffer.toLowerCase().indexOf(CLOSE);
        if (end === -1) {
          // Keep a possible partial "</think" at the end for the next chunk.
          const keep = Math.min(buffer.length, CLOSE.length - 1);
          reasoning += buffer.slice(0, buffer.length - keep);
          buffer = buffer.slice(buffer.length - keep);
          return out;
        }
        reasoning += buffer.slice(0, end);
        buffer = buffer.slice(end + CLOSE.length);
        inside = false;
        // The answer usually starts after a blank line: don't emit it.
        buffer = buffer.replace(/^\s+/, "");
        continue;
      }
      const start = buffer.toLowerCase().indexOf(OPEN);
      // A "</think>" before any visible text: the block was opened by the template.
      const strayClose = !seenVisible ? buffer.toLowerCase().indexOf(CLOSE) : -1;
      if (strayClose !== -1 && (start === -1 || strayClose < start)) {
        reasoning += buffer.slice(0, strayClose);
        buffer = buffer.slice(strayClose + CLOSE.length).replace(/^\s+/, "");
        continue;
      }
      if (start === -1) {
        // Hold back anything that could be the start of a tag.
        let keep = 0;
        for (let k = Math.min(buffer.length, CLOSE.length - 1); k > 0; k--) {
          const tail = buffer.slice(-k).toLowerCase();
          if (OPEN.startsWith(tail) || (!seenVisible && CLOSE.startsWith(tail))) {
            keep = k;
            break;
          }
        }
        const visible = buffer.slice(0, buffer.length - keep);
        buffer = buffer.slice(buffer.length - keep);
        if (visible.trim()) seenVisible = true;
        return out + visible;
      }
      const visible = buffer.slice(0, start);
      if (visible.trim()) seenVisible = true;
      out += visible;
      buffer = buffer.slice(start + OPEN.length);
      inside = true;
    }
  }

  /** Whatever is still held back, once the stream has ended. */
  function flush(): string {
    const rest = inside ? "" : buffer;
    if (inside) reasoning += buffer;
    buffer = "";
    return rest;
  }

  return { push, flush, reasoning: () => reasoning.trim() };
}

/**
 * A fetch for the AI SDK's OpenRouter provider pointed at a local server:
 * renames llama.cpp's `reasoning_content` to `reasoning` in the streamed
 * JSON, so the reasoning arrives as reasoning rather than being dropped.
 */
export function withReasoningContentAsReasoning(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await base(input, init);
    if (!res.body || !(res.headers.get("content-type") ?? "").includes("event-stream")) return res;
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let pending = "";
    const rename = (line: string) => line.replace(/"reasoning_content"\s*:/g, '"reasoning":');
    const body = res.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          pending += decoder.decode(chunk, { stream: true });
          const lines = pending.split("\n");
          pending = lines.pop() ?? "";
          if (lines.length) controller.enqueue(encoder.encode(lines.map(rename).join("\n") + "\n"));
        },
        flush(controller) {
          pending += decoder.decode();
          if (pending) controller.enqueue(encoder.encode(rename(pending)));
        },
      })
    );
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}
