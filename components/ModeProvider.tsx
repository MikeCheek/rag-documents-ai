"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ChatMode } from "@/types";

const STORAGE_KEY = "reading-room:mode";
const DEEP_MODE_STORAGE_KEY = "reading-room:deep-mode";

/**
 * Deep Thinking and Deep Research are mutually exclusive: at most one is
 * on at a time, and both can be off. They only apply in Agent mode.
 */
export type DeepMode = "off" | "thinking" | "research";

const ModeContext = createContext<{
  mode: ChatMode;
  setMode: (mode: ChatMode) => void;
  deepMode: DeepMode;
  setDeepMode: (deepMode: DeepMode) => void;
} | null>(null);

export function ModeProvider({ children }: { children: React.ReactNode }) {
  // Starts as "rag" for a stable server-render, then syncs from
  // localStorage once mounted — avoids a hydration mismatch from reading
  // localStorage during the initial render.
  const [mode, setModeState] = useState<ChatMode>("rag");
  const [deepMode, setDeepModeState] = useState<DeepMode>("off");

  useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "agent" || stored === "rag") setModeState(stored);
    const storedDeep = window.localStorage.getItem(DEEP_MODE_STORAGE_KEY);
    if (storedDeep === "thinking" || storedDeep === "research") setDeepModeState(storedDeep);
  }, []);

  function setMode(next: ChatMode) {
    setModeState(next);
    window.localStorage.setItem(STORAGE_KEY, next);
  }

  function setDeepMode(next: DeepMode) {
    setDeepModeState(next);
    window.localStorage.setItem(DEEP_MODE_STORAGE_KEY, next);
  }

  return (
    <ModeContext.Provider value={{ mode, setMode, deepMode, setDeepMode }}>
      {children}
    </ModeContext.Provider>
  );
}

export function useMode() {
  const ctx = useContext(ModeContext);
  if (!ctx) throw new Error("useMode must be used within a ModeProvider");
  return ctx;
}
