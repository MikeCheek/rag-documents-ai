import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => ({}), documentsTable: {}, chunksTable: {}, documentFilesTable: {} }));

import { runForModel, runInSandbox, sandboxUrl } from "@/lib/agent/sandbox";
import { getAvailableBuiltinTools } from "@/lib/agent/tools";

const settings = { searxngBaseUrl: null } as any;
const names = () => getAvailableBuiltinTools(settings).map((t) => t.function.name);

afterEach(() => {
  delete process.env.SANDBOX_URL;
  vi.unstubAllGlobals();
});

describe("run_python availability", () => {
  it("is offered only when the sandbox is set up", () => {
    expect(names()).not.toContain("run_python");
    process.env.SANDBOX_URL = "http://sandbox:8000/";
    expect(sandboxUrl()).toBe("http://sandbox:8000");
    expect(names()).toContain("run_python");
  });
});

describe("runForModel", () => {
  it("keeps the output and counts figures instead of sending the images", () => {
    const r = runForModel({ exitCode: 0, timedOut: false, stdout: "42\n", stderr: "", figures: ["AAAA", "BBBB"], files: ["sales.csv"] });
    expect(r).toMatchObject({ exitCode: 0, stdout: "42\n", files: ["data/sales.csv"] });
    expect(String(r.figures)).toMatch(/^2 figure\(s\)/);
    expect(JSON.stringify(r)).not.toContain("AAAA");
  });

  it("says when nothing was printed and when it timed out", () => {
    const r = runForModel({ exitCode: -9, timedOut: true, stdout: "", stderr: "", figures: [], files: [] });
    expect(r.stdout).toBe("(nothing printed)");
    expect(r).toHaveProperty("timedOut");
    expect(r.figures).toBe("none");
  });
});

describe("runInSandbox", () => {
  it("posts the code and files, and surfaces the sandbox's errors", async () => {
    process.env.SANDBOX_URL = "http://sandbox:8000";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "sandbox busy" }), { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(runInSandbox("print(1)", [{ name: "a.csv", text: "x" }])).rejects.toThrow("sandbox busy");
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe("http://sandbox:8000/run");
    expect(JSON.parse(init.body)).toMatchObject({ code: "print(1)", files: [{ name: "a.csv" }], timeout: 30 });
  });

  it("refuses without a sandbox or without code", async () => {
    await expect(runInSandbox("print(1)", [])).rejects.toThrow(/isn't set up/);
    process.env.SANDBOX_URL = "http://sandbox:8000";
    await expect(runInSandbox("  ", [])).rejects.toThrow(/code is required/);
  });
});
