import { describe, expect, it } from "vitest";
import { traceUrl, tracingConfigured } from "@/lib/tracing";

const keys = { LANGFUSE_PUBLIC_KEY: "pk", LANGFUSE_SECRET_KEY: "sk" };
const id = "0123456789abcdef0123456789abcdef";

describe("trace links", () => {
  it("is on only with both keys", () => {
    expect(tracingConfigured({})).toBe(false);
    expect(tracingConfigured({ LANGFUSE_PUBLIC_KEY: "pk" })).toBe(false);
    expect(tracingConfigured(keys)).toBe(true);
  });

  it("points the browser at the trace's page", () => {
    expect(traceUrl(id, keys)).toBe(`http://localhost:3100/project/reading-room/traces/${id}`);
    expect(traceUrl(id, { ...keys, LANGFUSE_PUBLIC_URL: "https://traces.example/", LANGFUSE_PROJECT_ID: "p1" }))
      .toBe(`https://traces.example/project/p1/traces/${id}`);
  });

  it("gives no link without tracing or a real trace id", () => {
    expect(traceUrl(id, {})).toBeNull();
    expect(traceUrl("", keys)).toBeNull();
    expect(traceUrl("not-a-trace", keys)).toBeNull();
  });
});
