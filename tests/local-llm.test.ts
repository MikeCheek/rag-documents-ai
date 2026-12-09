import { streamText } from "ai";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/settings/local-llm/test/route";
import { getAgentModel, getLlmClient } from "@/lib/rag/clients";

const settings = {
  localLlm: { baseUrl: "http://localhost:3500/v1", model: "local-model" },
  openrouterModel: "openrouter/free",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function testRequest(config: unknown) {
  return new NextRequest("http://localhost/api/settings/local-llm/test", {
    method: "POST",
    body: JSON.stringify(config),
  });
}

it("streams chat and Agent replies from the configured local endpoint without an OpenRouter key", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("LOCAL_LLM_API_KEY", "");
  const chunks = [
    { choices: [{ index: 0, delta: { role: "assistant", content: "Local answer" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  const fetchMock = vi.fn(async (_input: unknown, _init: RequestInit) =>
    new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    })
  );
  vi.stubGlobal("fetch", fetchMock);

  const stream = await getLlmClient(settings).chat.completions.create({
    model: settings.localLlm.model,
    messages: [{ role: "user", content: "Hello" }],
    stream: true,
  });
  let answer = "";
  for await (const chunk of stream) answer += chunk.choices[0]?.delta.content ?? "";
  expect(answer).toBe("Local answer");

  const agent = streamText({ model: getAgentModel(settings), prompt: "Hello" });
  expect(await agent.text).toBe("Local answer");

  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const [url, init] of fetchMock.mock.calls) {
    expect(String(url)).toBe("http://localhost:3500/v1/chat/completions");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toMatchObject({ model: "local-model", stream: true });
  }
});

it("tests the draft endpoint with the configured model and reports unreachable loopback hosts", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } }
    ))
    .mockRejectedValueOnce(new TypeError("fetch failed"));
  vi.stubGlobal("fetch", fetchMock);

  const success = await POST(testRequest(settings.localLlm));
  expect(success.status).toBe(200);
  expect(await success.json()).toEqual({ ok: true });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ model: "local-model", stream: true });

  const failure = await POST(testRequest(settings.localLlm));
  expect(failure.status).toBe(502);
  expect((await failure.json()).error).toContain("host.docker.internal");

  const invalid = await POST(testRequest({ ...settings.localLlm, baseUrl: "https://example.com/v1" }));
  expect(invalid.status).toBe(400);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
