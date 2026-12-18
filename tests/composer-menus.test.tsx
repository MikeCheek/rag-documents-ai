// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ModeProvider } from "@/components/ModeProvider";
import { ComposerToolsButton } from "@/components/ComposerOptions";
import { ModelSwitch } from "@/components/ModelSwitch";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (text: string) =>
  [...host!.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

async function mount(element: React.ReactElement, fetchMock: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return fetchMock(url, init);
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(ModeProvider, null, element)));
  await settle();
  return calls;
}

describe("Tools menu", () => {
  it("attaches files, opens the deep modes and switches a connector", async () => {
    const onAttach = vi.fn();
    const calls = await mount(createElement(ComposerToolsButton, { onAttach }), (url) =>
      url === "/api/mcp-servers"
        ? json({ servers: [{ id: "s1", name: "lastminute-com", enabled: true }, { id: "s2", name: "microchip", enabled: false }] })
        : json({ ok: true })
    );
    act(() => (host!.querySelector('[aria-label^="Tools"]') as HTMLButtonElement).click());
    await settle();
    expect(button("Connectors").textContent).toContain("1 of 2 on");

    act(() => button("Deep modes").click());
    expect(button("Deep research")).toBeTruthy();
    act(() => button("Deep research").click());
    expect(host!.querySelector('[role="menu"]')).toBeNull();
    // The dot on the button says a deep mode is on.
    expect(host!.querySelector('[aria-label^="Tools"] span')).not.toBeNull();

    act(() => (host!.querySelector('[aria-label^="Tools"]') as HTMLButtonElement).click());
    await settle();
    act(() => button("Connectors").click());
    const toggle = [...host!.querySelectorAll('input[role="switch"]')][1] as HTMLInputElement;
    await act(async () => toggle.click());
    expect(calls.at(-1)).toEqual({ url: "/api/mcp-servers/s2", body: { enabled: true } });

    act(() => button("Connectors").click()); // back
    act(() => button("Add files or photos").click());
    expect(onAttach).toHaveBeenCalled();
  });
});

describe("Model chip", () => {
  const settings = { limits: { openrouterModel: "meta-llama/llama-3.3-70b-instruct:free", localLlm: { model: "Qwen3-8B-GGUF" }, localLlmSaved: { model: "Qwen3-8B-GGUF" } } };

  it("shows the model answering now and picks another free OpenRouter model", async () => {
    const calls = await mount(createElement(ModelSwitch, {}), (url, init) =>
      url === "/api/settings" && !init?.method
        ? json(settings)
        : url === "/api/openrouter-models"
          ? json({ models: [
            { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B (free)", supportsTools: true },
            { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B (free)", supportsTools: false },
          ] })
          : json({ ok: true })
    );
    const chip = host!.querySelector('[aria-label^="Model:"]') as HTMLButtonElement;
    expect(chip.textContent).toContain("Qwen3-8B");

    act(() => chip.click());
    expect(button("llama-3.3-70b-instruct").textContent).toContain("free cloud model");
    act(() => button("Other OpenRouter models").click());
    await settle();
    const input = host!.querySelector("input") as HTMLInputElement;
    expect(input).toBeTruthy();
    await act(async () => button("Qwen3 235B").click());
    await settle();
    expect(calls.find((c) => c.url === "/api/settings" && c.body)).toEqual({
      url: "/api/settings",
      body: { useLocalLlm: false, openrouterModel: "qwen/qwen3-235b-a22b:free" },
    });
    expect((host!.querySelector('[aria-label^="Model:"]') as HTMLElement).textContent).toContain("qwen3-235b-a22b");
  });
});
