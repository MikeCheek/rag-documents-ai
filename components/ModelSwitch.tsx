"use client";

import { useCallback, useEffect, useState } from "react";
import { Cloud, Cpu } from "lucide-react";
import { cn } from "@/lib/utils";

type ModelState = {
  openrouterModel: string;
  localLlm: { model: string } | null;
  localLlmSaved: { model: string } | null;
};

/** Other parts of the page (the tool-calling warning) can listen for this. */
export const MODEL_CHANGED_EVENT = "reading-room:model-changed";

function shortModel(id: string): string {
  const name = id.split("/").at(-1) ?? id;
  return name.replace(/-GGUF.*$/i, "").replace(/:free$/i, "");
}

/**
 * The composer's switch between OpenRouter and the local model. It changes
 * the app-wide setting (the same one as Settings → Method → General), so
 * every answer, summary and agent step uses the model picked here. The
 * local model's address is kept while OpenRouter is in use.
 */
export function ModelSwitch({ disabled }: { disabled?: boolean }) {
  const [state, setState] = useState<ModelState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  if (!state) return null;
  const local = !!state.localLlm;
  const localName = state.localLlm?.model ?? state.localLlmSaved?.model;

  async function choose(useLocal: boolean) {
    if (!state || saving || useLocal === local) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ useLocalLlm: useLocal }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      setState((prev) => prev && {
        ...prev,
        localLlm: useLocal ? prev.localLlmSaved : null,
      });
      window.dispatchEvent(new Event(MODEL_CHANGED_EVENT));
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
        role="radio"
        aria-checked={active}
        onClick={() => choose(useLocal)}
        disabled={disabled || saving || unavailable}
        title={
          unavailable
            ? "No local model is set up yet: add one in Settings → Method → General"
            : useLocal
              ? `Local model: ${localName}`
              : `OpenRouter: ${state.openrouterModel}`
        }
        className={cn(
          "flex items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-colors disabled:cursor-not-allowed",
          active ? "bg-ink-600 text-paper-100" : "text-paper-400 hover:text-paper-200 disabled:hover:text-paper-400",
          unavailable && "opacity-40"
        )}
      >
        <Icon size={12} className={active ? (useLocal ? "text-teal-400" : "text-brass-300") : undefined} />
        <span className="hidden sm:inline">{useLocal ? "Local" : "OpenRouter"}</span>
      </button>
    );
  };

  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <div
        role="radiogroup"
        aria-label="Answering model"
        className={cn("flex items-center rounded-full border border-ink-600 p-0.5", saving && "opacity-60")}
      >
        {option(false)}
        {option(true)}
      </div>
      <span className="hidden md:inline text-[11px] text-paper-400 truncate max-w-[160px]" title={local ? localName : state.openrouterModel}>
        {local ? shortModel(localName ?? "") : shortModel(state.openrouterModel)}
      </span>
      {error && <span className="text-[11px] text-rust-400 truncate max-w-[200px]" title={error}>{error}</span>}
    </div>
  );
}
