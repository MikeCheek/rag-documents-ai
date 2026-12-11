import { describe, expect, it } from "vitest";
import { problemFromStatus } from "@/lib/rag/local-health";

describe("problemFromStatus", () => {
  it("passes on Local AI Lab's error message", () => {
    expect(problemFromStatus({ llm: { state: "error", message: "The GPU driver stopped responding. Press Win+Ctrl+Shift+B" } }))
      .toEqual({ message: "The GPU driver stopped responding. Press Win+Ctrl+Shift+B" });
  });
  it("reports a restart after a freeze", () => {
    expect(problemFromStatus({ llm: { state: "starting", message: "Restarting: the model stopped answering" } })?.message)
      .toBe("Local AI Lab is restarting the model: the model stopped answering.");
  });
  it("is quiet while running, loading or stopped", () => {
    for (const llm of [
      { state: "running", message: "Ready" },
      { state: "starting", message: "Loading model…" },
      { state: "stopped", message: "" },
    ]) expect(problemFromStatus({ llm })).toBeNull();
  });
  it("ignores servers that aren't a Lab", () => {
    expect(problemFromStatus({ status: "ok" })).toBeNull();
    expect(problemFromStatus(null)).toBeNull();
  });
});
