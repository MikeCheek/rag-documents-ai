"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ToolsIcon } from "./icons/ToolsIcon";
import { useMenuKeys } from "./useMenuKeys";
import { Brain, Check, ChevronLeft, ChevronRight, Paperclip, Plug, Telescope, X } from "lucide-react";
import { useMode, type DeepMode } from "./ModeProvider";
import { cn } from "@/lib/utils";
import type { ModelToolCheck } from "@/types";

const DEEP_OPTIONS: {
  value: Exclude<DeepMode, "off">;
  label: string;
  description: string;
  icon: typeof Brain;
}[] = [
  {
    value: "thinking",
    label: "Deep thinking",
    description: "Reasons longer and double-checks before answering",
    icon: Brain,
  },
  {
    value: "research",
    label: "Deep research",
    description: "Searches more widely and cross-checks its sources",
    icon: Telescope,
  },
];

type Server = { id: string; name: string; enabled: boolean };
type Panel = "main" | "deep" | "connectors";

/**
 * The tools button at the bottom-left of the composer. Its menu opens
 * above it: attach files or photos, and two submenus, the deep modes and
 * the connectors (MCP servers) the agent may use. Picking a deep mode turns
 * it on (and the other off); picking the one that's on turns it off. Deep
 * modes run in Agent mode, so picking one from RAG mode switches to Agent.
 */
export function ComposerToolsButton({ disabled, onAttach }: { disabled?: boolean; onAttach: () => void }) {
  const { mode, setMode, deepMode, setDeepMode } = useMode();
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>("main");
  const [modelCheck, setModelCheck] = useState<ModelToolCheck | null>(null);
  const [servers, setServers] = useState<Server[] | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const activeDeep = mode === "agent" ? deepMode : "off";
  const back = useCallback(() => setPanel("main"), []);
  useMenuKeys(menuRef, open, panel, panel === "main" ? undefined : back);

  // Whether the model reasons on its own decides what Deep thinking does,
  // so the menu says which it will be. Checked once, when first opened.
  useEffect(() => {
    if (!open || modelCheck) return;
    fetch("/api/agent-model-check")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: ModelToolCheck | null) => json?.modelId && setModelCheck(json))
      .catch(() => {});
  }, [open, modelCheck]);

  // The connectors, read each time the menu opens (Settings may change them).
  useEffect(() => {
    if (!open) return;
    fetch("/api/mcp-servers")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => json?.servers && setServers(json.servers.map((s: Server) => ({ id: s.id, name: s.name, enabled: s.enabled }))))
      .catch(() => {});
  }, [open]);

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

  function toggle() {
    setOpen((o) => !o);
    setPanel("main");
  }

  function pick(value: Exclude<DeepMode, "off">) {
    const turningOn = !(mode === "agent" && deepMode === value);
    setDeepMode(turningOn ? value : "off");
    if (turningOn && mode !== "agent") setMode("agent");
    setOpen(false);
  }

  async function setServer(server: Server, enabled: boolean) {
    setServerError(null);
    setServers((list) => list?.map((s) => (s.id === server.id ? { ...s, enabled } : s)) ?? null);
    try {
      const res = await fetch(`/api/mcp-servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
    } catch (err) {
      setServers((list) => list?.map((s) => (s.id === server.id ? { ...s, enabled: !enabled } : s)) ?? null);
      setServerError(err instanceof Error ? err.message : "Couldn't change it.");
    }
  }

  const deepLabel = DEEP_OPTIONS.find((o) => o.value === activeDeep)?.label ?? "Off";
  const onCount = servers?.filter((s) => s.enabled).length ?? 0;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Tools: attach files, deep modes, connectors"
        title="Tools"
        className={cn(
          "relative flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-full border transition-colors",
          open
            ? "border-brass-400/60 bg-ink-700 text-brass-300"
            : "border-ink-600 text-paper-400 hover:text-paper-200 hover:bg-ink-700",
          "disabled:opacity-40 disabled:cursor-not-allowed"
        )}
      >
        <ToolsIcon size={16} />
        {activeDeep !== "off" && (
          <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-brass-300 ring-2 ring-ink-800" aria-hidden />
        )}
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Tools"
          className="absolute bottom-full left-0 mb-2 w-[min(18rem,calc(100vw-2rem))] rounded-xl border border-ink-600 bg-ink-850 p-1.5 shadow-xl z-30 animate-rise"
        >
          {panel === "main" && (
            <>
              <MenuRow
                icon={Paperclip}
                label="Add files or photos"
                hint="PDF, Word, Excel, text, code, images"
                onClick={() => {
                  setOpen(false);
                  onAttach();
                }}
              />
              <div className="my-1 border-t border-ink-600" />
              <MenuRow icon={Brain} label="Deep modes" value={deepLabel} submenu onClick={() => setPanel("deep")} />
              <MenuRow
                icon={Plug}
                label="Connectors"
                value={servers ? (servers.length ? `${onCount} of ${servers.length} on` : "None") : undefined}
                submenu
                onClick={() => setPanel("connectors")}
              />
            </>
          )}

          {panel === "deep" && (
            <>
              <SubmenuHeader title="Deep modes" onBack={() => setPanel("main")} />
              {DEEP_OPTIONS.map((opt) => {
                const active = activeDeep === opt.value;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={active}
                    onClick={() => pick(opt.value)}
                    className={cn(
                      "w-full flex items-start gap-3 rounded-lg px-2.5 py-2 text-left transition-colors",
                      active ? "bg-ink-700" : "hover:bg-ink-700/70"
                    )}
                  >
                    <Icon size={16} className={cn("mt-0.5 shrink-0", active ? "text-brass-300" : "text-paper-400")} />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-paper-200">{opt.label}</span>
                      <span className="block text-xs text-paper-400 leading-snug">{opt.description}</span>
                      {opt.value === "thinking" && modelCheck && (
                        <span className="block mt-1 text-[11px] text-paper-400/80 leading-snug">{thinkingNote(modelCheck)}</span>
                      )}
                    </span>
                    <span className="w-4 shrink-0 mt-0.5">{active && <Check size={15} className="text-brass-300" />}</span>
                  </button>
                );
              })}
              {mode !== "agent" && (
                <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-paper-400 border-t border-ink-600 mt-1">
                  Deep modes run in Agent mode: picking one switches to it.
                </p>
              )}
            </>
          )}

          {panel === "connectors" && (
            <>
              <SubmenuHeader title="Connectors" onBack={() => setPanel("main")} />
              {servers === null ? (
                <p className="px-2.5 py-2 text-xs text-paper-400">Loading…</p>
              ) : servers.length === 0 ? (
                <p className="px-2.5 py-2 text-xs text-paper-400">No MCP servers yet.</p>
              ) : (
                <div className="max-h-64 overflow-y-auto">
                  {servers.map((s) => (
                    <label
                      key={s.id}
                      className="flex items-center gap-3 rounded-lg px-2.5 py-2 hover:bg-ink-700/70 cursor-pointer"
                    >
                      <Plug size={15} className={cn("shrink-0", s.enabled ? "text-teal-400" : "text-paper-400")} />
                      <span className="flex-1 min-w-0 text-sm text-paper-200 truncate">{s.name}</span>
                      <input
                        type="checkbox"
                        role="switch"
                        checked={s.enabled}
                        onChange={(e) => setServer(s, e.target.checked)}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "relative h-4 w-7 rounded-full transition-colors shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-brass-400",
                          s.enabled ? "bg-teal-500" : "bg-ink-600"
                        )}
                      >
                        <span className={cn("absolute top-0.5 h-3 w-3 rounded-full bg-paper-100 transition-all", s.enabled ? "left-3.5" : "left-0.5")} />
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {serverError && <p className="px-2.5 py-1 text-[11px] text-rust-300">{serverError}</p>}
              <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-paper-400 border-t border-ink-600 mt-1 leading-snug">
                Tools from servers that are on are offered in Agent mode.{" "}
                <Link href="/settings" className="text-brass-300 hover:underline">Manage in Settings</Link>
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function MenuRow({
  icon: Icon,
  label,
  hint,
  value,
  submenu,
  onClick,
}: {
  icon: typeof Brain;
  label: string;
  hint?: string;
  value?: string;
  submenu?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-haspopup={submenu ? "menu" : undefined}
      onClick={onClick}
      className="w-full flex items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-ink-700/70 transition-colors"
    >
      <Icon size={16} className="shrink-0 text-paper-400" />
      <span className="flex-1 min-w-0">
        <span className="block text-sm text-paper-200">{label}</span>
        {hint && <span className="block text-[11px] text-paper-400 truncate">{hint}</span>}
      </span>
      {value && <span className="text-[11px] text-paper-400 shrink-0">{value}</span>}
      {submenu && <ChevronRight size={14} className="text-paper-400 shrink-0" />}
    </button>
  );
}

function SubmenuHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <button
      type="button"
      data-menu-back
      onClick={onBack}
      className="w-full flex items-center gap-1.5 px-1.5 pt-1 pb-2 mb-1 border-b border-ink-600 text-xs text-paper-400 hover:text-paper-200 transition-colors"
    >
      <ChevronLeft size={14} /> <span className="font-medium text-paper-300">{title}</span>
    </button>
  );
}

function thinkingNote(check: ModelToolCheck): string {
  if (check.local) {
    return "Uses the local model's reasoning if it has one (Qwen3, DeepSeek R1…); otherwise it drafts, then reviews the draft.";
  }
  if (check.supportsReasoning === true) return `${check.modelId} reasons before answering; you can read its reasoning.`;
  if (check.supportsReasoning === false) {
    return `${check.modelId} can't reason on its own, so it drafts an answer, then reviews it against the sources (one extra call).`;
  }
  return "Uses the model's reasoning if it has one; otherwise it drafts, then reviews the draft.";
}

/** The active deep mode, shown next to "Search in"; the × turns it off. */
export function DeepModeChip() {
  const { mode, deepMode, setDeepMode } = useMode();
  if (mode !== "agent" || deepMode === "off") return null;
  const opt = DEEP_OPTIONS.find((o) => o.value === deepMode)!;
  const Icon = opt.icon;
  return (
    <span className="flex items-center gap-1.5 rounded-full border border-brass-400/60 bg-brass-400/10 pl-2.5 pr-1 py-0.5 text-xs text-brass-300">
      <Icon size={12} className="shrink-0" />
      {opt.label}
      <button
        type="button"
        onClick={() => setDeepMode("off")}
        className="rounded-full p-0.5 hover:bg-brass-400/20 transition-colors"
        aria-label={`Turn off ${opt.label.toLowerCase()}`}
        title={`Turn off ${opt.label.toLowerCase()}`}
      >
        <X size={11} />
      </button>
    </span>
  );
}
