"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Cloud, Cpu, Loader2, Search, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMenuKeys } from "./useMenuKeys";
import { useMode } from "./ModeProvider";

type ModelState = {
  openrouterModel: string;
  localLlm: { model: string } | null;
  localLlmSaved: { model: string } | null;
};
type FreeModel = { id: string; name: string; supportsTools: boolean; contextTokens?: number | null };
type ModelInfo = {
  local: { model: string; contextTokens: number | null } | null;
  openrouter: { model: string; contextTokens: number | null; supportsTools: boolean | null };
};

/** 12800 -> "12.8K", 131072 -> "131K", 1000000 -> "1M". */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 100_000) return `${Math.round(tokens / 1000)}K`;
  return `${+(tokens / 1000).toFixed(1)}K`;
}

/** Other parts of the page (the tool-calling warning) can listen for this. */
export const MODEL_CHANGED_EVENT = "reading-room:model-changed";

function shortModel(id: string): string {
  const name = id.split("/").at(-1) ?? id;
  return name.replace(/-GGUF.*$/i, "").replace(/:free$/i, "");
}

/**
 * The composer's model chip: the model answering now, and a menu to pick
 * the local model, the OpenRouter model, or another free OpenRouter model.
 * It changes the app-wide setting (the same one as Settings → Method →
 * General), so every answer, summary and agent step uses it. The local
 * model's address is kept while OpenRouter is in use.
 */
export function ModelSwitch({ disabled }: { disabled?: boolean }) {
  const [state, setState] = useState<ModelState | null>(null);
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<"main" | "models">("main");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<FreeModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const { mode } = useMode();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const back = useCallback(() => setPanel("main"), []);
  useMenuKeys(menuRef, open, panel, panel === "main" ? undefined : back);

  const load = useCallback(() => {
    fetch("/api/settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        const s = json?.limits;
        if (s && typeof s.openrouterModel === "string") {
          setState({ openrouterModel: s.openrouterModel, localLlm: s.localLlm ?? null, localLlmSaved: s.localLlmSaved ?? null });
        }
      })
      .catch(() => {});
  }, []);

  // Read again when the tab comes back: Settings may have changed it.
  useEffect(() => {
    load();
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (panel !== "main") setPanel("main");
      else {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, panel]);

  // Context sizes and tool support, read when the menu opens (and when the
  // model changes, for the Agent-mode warning on the chip).
  const modelKey = state ? `${state.openrouterModel}|${state.localLlm?.model ?? ""}` : "";
  useEffect(() => {
    if (!modelKey) return;
    fetch("/api/model-info")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: ModelInfo | null) => json?.openrouter && setInfo(json))
      .catch(() => {});
  }, [modelKey, open]);

  // OpenRouter's free models, loaded the first time that submenu opens.
  useEffect(() => {
    if (panel !== "models" || models) return;
    fetch("/api/openrouter-models")
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
        setModels(json.models ?? []);
      })
      .catch((err) => setModelsError(err instanceof Error ? err.message : "Couldn't load the models."));
  }, [panel, models]);

  const shownModels = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (models ?? []).filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  }, [filter, models]);

  if (!state) return null;
  const local = !!state.localLlm;
  const localName = state.localLlm?.model ?? state.localLlmSaved?.model;
  const current = local ? shortModel(localName ?? "") : shortModel(state.openrouterModel);
  // Agent mode needs a model that calls tools; OpenRouter says which do.
  const noTools =
    mode === "agent" && !local && info?.openrouter.model === state.openrouterModel && info.openrouter.supportsTools === false;
  const contextOf = (useLocal: boolean) => {
    const tokens = useLocal ? info?.local?.contextTokens : info?.openrouter.model === state.openrouterModel ? info.openrouter.contextTokens : null;
    return tokens ? `${formatTokens(tokens)} context` : null;
  };

  async function apply(patch: { useLocalLlm: boolean; openrouterModel?: string }) {
    if (!state || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      setState((prev) => prev && {
        ...prev,
        openrouterModel: patch.openrouterModel ?? prev.openrouterModel,
        localLlm: patch.useLocalLlm ? prev.localLlmSaved : null,
      });
      window.dispatchEvent(new Event(MODEL_CHANGED_EVENT));
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't switch the model.");
    } finally {
      setSaving(false);
    }
  }

  const option = (useLocal: boolean) => {
    const active = useLocal === local;
    const unavailable = useLocal && !localName;
    const Icon = useLocal ? Cpu : Cloud;
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={active}
        onClick={() => (active ? setOpen(false) : apply({ useLocalLlm: useLocal }))}
        disabled={saving || unavailable}
        className={cn(
          "w-full flex items-start gap-3 rounded-lg px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed",
          active ? "bg-ink-700" : "hover:bg-ink-700/70",
          unavailable && "opacity-50"
        )}
      >
        <Icon size={16} className={cn("mt-0.5 shrink-0", useLocal ? "text-teal-400" : "text-brass-300")} />
        <span className="flex-1 min-w-0">
          <span className="block text-sm text-paper-200 truncate">
            {useLocal ? (localName ? shortModel(localName) : "Local model") : shortModel(state.openrouterModel)}
          </span>
          <span className="block text-xs text-paper-400 leading-snug">
            {unavailable
              ? "Not set up: add one in Settings → Method → General"
              : useLocal
                ? "On this computer: private and free, slower"
                : "OpenRouter, free cloud model: faster, with a daily limit"}
          </span>
          {!unavailable && contextOf(useLocal) && (
            <span className="block mt-0.5 text-[10px] font-mono text-paper-400/80">{contextOf(useLocal)}</span>
          )}
        </span>
        <span className="w-4 shrink-0 mt-0.5">{active && <Check size={15} className="text-brass-300" />}</span>
      </button>
    );
  };

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          setPanel("main");
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Model: ${current}. Change model`}
        title={
          noTools
            ? `${state.openrouterModel} can't call tools, so Agent mode won't work well. Pick another model.`
            : local ? `Local model: ${localName}` : `OpenRouter: ${state.openrouterModel}`
        }
        className={cn(
          "flex items-center gap-1.5 h-8 rounded-full px-2.5 text-xs transition-colors min-w-0 max-w-[180px] sm:max-w-[220px]",
          open ? "bg-ink-700 text-paper-100" : "text-paper-300 hover:bg-ink-700 hover:text-paper-100",
          "disabled:opacity-40 disabled:cursor-not-allowed"
        )}
      >
        {saving ? (
          <Loader2 size={12} className="animate-spin shrink-0" />
        ) : local ? (
          <Cpu size={12} className="text-teal-400 shrink-0" />
        ) : (
          <Cloud size={12} className="text-brass-300 shrink-0" />
        )}
        <span className="truncate">{current}</span>
        {noTools && <AlertTriangle size={12} className="text-rust-400 shrink-0" aria-label="Can't call tools" />}
        <ChevronDown size={12} className={cn("shrink-0 text-paper-400 transition-transform", open && "rotate-180")} />
      </button>
      {error && !open && (
        <span className="absolute bottom-full right-0 mb-1 whitespace-nowrap text-[11px] text-rust-400" title={error}>
          {error.length > 60 ? `${error.slice(0, 60)}…` : error}
        </span>
      )}

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Answering model"
          className="absolute bottom-full right-0 mb-2 w-[min(19rem,calc(100vw-2rem))] rounded-xl border border-ink-600 bg-ink-850 p-1.5 shadow-xl z-30 animate-rise"
        >
          {panel === "main" ? (
            <>
              <p className="px-2.5 pt-1 pb-1.5 text-[11px] uppercase tracking-wide text-paper-400">Answering model</p>
              {noTools && (
                <p role="status" className="mx-1 mb-1 flex items-start gap-1.5 rounded-lg border border-rust-500/40 bg-rust-500/10 px-2 py-1.5 text-[11px] text-rust-300 leading-snug">
                  <AlertTriangle size={12} className="mt-px shrink-0" />
                  This model can&apos;t call tools, so Agent mode won&apos;t work well. Pick the local model or one marked with a wrench.
                </p>
              )}
              {option(true)}
              {option(false)}
              <div className="my-1 border-t border-ink-600" />
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                onClick={() => setPanel("models")}
                className="w-full flex items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-ink-700/70 transition-colors"
              >
                <Cloud size={16} className="shrink-0 text-paper-400" />
                <span className="flex-1 text-sm text-paper-200">Other OpenRouter models</span>
                <ChevronRight size={14} className="text-paper-400" />
              </button>
              {error && <p className="px-2.5 py-1 text-[11px] text-rust-300">{error}</p>}
              <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-paper-400 border-t border-ink-600 mt-1">
                Applies to the whole app.{" "}
                <Link href="/settings" className="text-brass-300 hover:underline">More in Settings</Link>
              </p>
            </>
          ) : (
            <>
              <button
                type="button"
                data-menu-back
                onClick={() => setPanel("main")}
                className="w-full flex items-center gap-1.5 px-1.5 pt-1 pb-2 mb-1 border-b border-ink-600 text-xs text-paper-400 hover:text-paper-200 transition-colors"
              >
                <ChevronLeft size={14} /> <span className="font-medium text-paper-300">Free OpenRouter models</span>
              </button>
              <div className="mx-1 mb-1 flex items-center gap-2 rounded-lg border border-ink-600 bg-ink-800 px-2 py-1 focus-within:border-brass-400/60">
                <Search size={12} className="text-paper-400" />
                <input
                  autoFocus
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Find a model…"
                  className="flex-1 min-w-0 bg-transparent text-xs text-paper-200 placeholder:text-paper-400 outline-none"
                />
              </div>
              <div className="max-h-64 overflow-y-auto">
                {modelsError ? (
                  <p className="px-2.5 py-2 text-xs text-rust-300">{modelsError}</p>
                ) : !models ? (
                  <p className="px-2.5 py-2 text-xs text-paper-400 flex items-center gap-1.5">
                    <Loader2 size={12} className="animate-spin" /> Loading models…
                  </p>
                ) : shownModels.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-paper-400">No model matches.</p>
                ) : (
                  shownModels.map((m) => {
                    const active = !local && m.id === state.openrouterModel;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        disabled={saving}
                        onClick={() => apply({ useLocalLlm: false, openrouterModel: m.id })}
                        className={cn(
                          "w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                          active ? "bg-ink-700" : "hover:bg-ink-700/70",
                          mode === "agent" && !m.supportsTools && "opacity-60"
                        )}
                        title={m.supportsTools ? `${m.id}: can call tools (Agent mode)` : `${m.id}: can't call tools, so Agent mode won't work well`}
                      >
                        <span className="flex-1 min-w-0">
                          <span className="block text-xs text-paper-200 truncate">{m.name.replace(/\s*\(free\)$/i, "")}</span>
                          <span className="block text-[10px] font-mono text-paper-400 truncate">
                            {m.id}
                            {m.contextTokens ? ` · ${formatTokens(m.contextTokens)}` : ""}
                          </span>
                        </span>
                        {m.supportsTools && <Wrench size={11} className="text-teal-400 shrink-0" aria-label="Calls tools" />}
                        <span className="w-4 shrink-0">{active && <Check size={14} className="text-brass-300" />}</span>
                      </button>
                    );
                  })
                )}
              </div>
              <p className="px-2.5 pt-1.5 pb-1 text-[10px] text-paper-400 border-t border-ink-600 mt-1 flex items-center gap-1">
                <Wrench size={10} className="text-teal-400" /> can call tools, which Agent mode needs
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
