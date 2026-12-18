import { streamText } from "ai";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/settings/local-llm/test/route";
import { getAgentModel, getLlmClient } from "@/lib/rag/clients";
import { resetLocalHealth } from "@/lib/rag/local-queue";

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
  resetLocalHealth();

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

  // One health check first (…/v1/models), then trusted for the next requests.
  expect(String(fetchMock.mock.calls[0][0])).toBe("http://localhost:3500/v1/models");
  const calls = fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/models"));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  for (const [url, init] of calls) {
    expect(String(url)).toBe("http://localhost:3500/v1/chat/completions");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toMatchObject({ model: "local-model", stream: true });
  }
  expect(JSON.parse(String(calls[1][1].body))).not.toHaveProperty("chat_template_kwargs");
  const lookup = streamText({ model: getAgentModel(settings, { skipLocalThinking: true }), prompt: "Search the web" });
  expect(await lookup.text).toBe("Local answer");
  expect(JSON.parse(String(fetchMock.mock.calls[3][1].body))).toMatchObject({
    chat_template_kwargs: { enable_thinking: false },
  });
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

it.each([
  [{ reasoning_content: "Checking the prompt" }, 200],
  [{ reasoning: "Checking the prompt" }, 200],
  [{ role: "assistant", content: " ", reasoning_content: null }, 502],
])("accepts generated text from the local model probe in %j", async (delta, status) => {
  const chunk = { choices: [{ index: 0, delta }] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
    `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } }
  )));

  const response = await POST(testRequest(settings.localLlm));
  expect(response.status).toBe(status);
});
