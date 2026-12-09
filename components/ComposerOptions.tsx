"use client";

import { useEffect, useRef, useState } from "react";
import { Brain, Check, Plus, Telescope, X } from "lucide-react";
import { useMode, type DeepMode } from "./ModeProvider";
import { cn } from "@/lib/utils";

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

/**
 * The "+" button at the bottom-left of the composer. Its menu opens above
 * the button. Picking a deep mode turns it on (and the other off); picking
 * the one that's already on turns it off. Deep modes run in Agent mode, so
 * picking one from RAG mode switches to Agent.
 */
export function ComposerOptionsButton({ disabled }: { disabled?: boolean }) {
  const { mode, setMode, deepMode, setDeepMode } = useMode();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function pick(value: Exclude<DeepMode, "off">) {
    const turningOn = !(mode === "agent" && deepMode === value);
    setDeepMode(turningOn ? value : "off");
    if (turningOn && mode !== "agent") setMode("agent");
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More options"
        title="More options"
        className={cn(
          "flex items-center justify-center h-8 w-8 rounded-full border transition-colors",
          open
            ? "border-brass-400/60 bg-ink-700 text-brass-300"
            : "border-ink-600 text-paper-400 hover:text-paper-200 hover:bg-ink-700",
          "disabled:opacity-40 disabled:cursor-not-allowed"
        )}
      >
        <Plus size={16} className={cn("transition-transform", open && "rotate-45")} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute bottom-full left-0 mb-2 w-72 rounded-xl border border-ink-600 bg-ink-850 p-1.5 shadow-xl z-30"
        >
          {DEEP_OPTIONS.map((opt) => {
            const active = mode === "agent" && deepMode === opt.value;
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
                </span>
                <span className="w-4 shrink-0 mt-0.5">
                  {active && <Check size={15} className="text-brass-300" />}
                </span>
              </button>
            );
          })}
          {mode !== "agent" && (
            <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-paper-400 border-t border-ink-600 mt-1">
              Deep modes run in Agent mode: picking one switches to it.
            </p>
          )}
        </div>
      )}
    </div>
  );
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
