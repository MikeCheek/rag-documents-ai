// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ModeProvider } from "@/components/ModeProvider";
import { ComposerToolsButton } from "@/components/ComposerOptions";
import { ModelSwitch } from "@/components/ModelSwitch";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const MODE_KEY = "reading-room:mode";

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

describe("menu keyboard", () => {
  it("focuses the first item, moves with the arrows, and opens and leaves submenus", async () => {
    await mount(createElement(ComposerToolsButton, { onAttach: () => {} }), () => json({ servers: [] }));
    act(() => (host!.querySelector('[aria-label^="Tools"]') as HTMLButtonElement).click());
    await settle();
    const menu = host!.querySelector('[role="menu"]') as HTMLElement;
    const key = (k: string) => act(() => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });
    expect(document.activeElement?.textContent).toContain("Add files or photos");
    key("ArrowDown");
    expect(document.activeElement?.textContent).toContain("Deep modes");
    key("ArrowUp");
    key("ArrowUp"); // wraps to the last item
    expect(document.activeElement?.textContent).toContain("Connectors");
    key("ArrowUp");
    key("ArrowRight");
    await settle();
    expect(document.activeElement?.textContent).toContain("Deep thinking");
    key("ArrowLeft");
    await settle();
    expect(host!.textContent).toContain("Add files or photos");
  });
});

describe("Model chip", () => {
  const settings = { limits: { openrouterModel: "meta-llama/llama-3.3-70b-instruct:free", localLlm: { model: "Qwen3-8B-GGUF" }, localLlmSaved: { model: "Qwen3-8B-GGUF" } } };

  it("shows the model answering now and picks another free OpenRouter model", async () => {
    const calls = await mount(createElement(ModelSwitch, {}), (url, init) =>
      url === "/api/settings" && !init?.method
        ? json(settings)
        : url === "/api/model-info"
          ? json({ local: { model: "Qwen3-8B-GGUF", contextTokens: 12_800 }, openrouter: { model: settings.limits.openrouterModel, contextTokens: 131_072, supportsTools: true } })
        : url === "/api/openrouter-models"
          ? json({ models: [
            { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B (free)", supportsTools: true, contextTokens: 40_960 },
            { id: "google/gemma-3-27b-it:free", name: "Gemma 3 27B (free)", supportsTools: false },
          ] })
          : json({ ok: true })
    );
    const chip = host!.querySelector('[aria-label^="Model:"]') as HTMLButtonElement;
    expect(chip.textContent).toContain("Qwen3-8B");

    act(() => chip.click());
    await settle();
    await settle();
    expect(button("llama-3.3-70b-instruct").textContent).toContain("free cloud model");
    expect(button("llama-3.3-70b-instruct").textContent).toContain("131K context");
    const localRow = [...host!.querySelectorAll('[role="menuitemradio"]')].find((b) => b.textContent?.includes("Qwen3-8B"));
    expect(localRow?.textContent).toContain("12.8K context");
    act(() => button("Other OpenRouter models").click());
    await settle();
    const input = host!.querySelector("input") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(button("Qwen3 235B").textContent).toContain("· 41K");
    await act(async () => button("Qwen3 235B").click());
    await settle();
    expect(calls.find((c) => c.url === "/api/settings" && c.body)).toEqual({
      url: "/api/settings",
      body: { useLocalLlm: false, openrouterModel: "qwen/qwen3-235b-a22b:free" },
    });
    expect((host!.querySelector('[aria-label^="Model:"]') as HTMLElement).textContent).toContain("qwen3-235b-a22b");
  });
});

describe("Model chip in Agent mode", () => {
  it("warns when the OpenRouter model can't call tools", async () => {
    window.localStorage.setItem(MODE_KEY, "agent");
    const model = "google/gemma-3-27b-it:free";
    await mount(createElement(ModelSwitch, {}), (url) =>
      url === "/api/settings"
        ? json({ limits: { openrouterModel: model, localLlm: null, localLlmSaved: null } })
        : json({ local: null, openrouter: { model, contextTokens: 131_072, supportsTools: false } })
    );
    const chip = host!.querySelector('[aria-label^="Model:"]') as HTMLButtonElement;
    expect(chip.title).toContain("can't call tools");
    act(() => chip.click());
    expect(host!.textContent).toContain("can't call tools, so Agent mode won't work well");
    window.localStorage.removeItem(MODE_KEY);
  });
});
