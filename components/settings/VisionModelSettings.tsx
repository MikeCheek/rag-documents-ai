"use client";

import { useEffect, useState } from "react";
import { FREE_VISION_MODELS } from "@/lib/rag/vision-models";

// Free OpenRouter models that read images (lib/rag/vision.ts tries them in turn).
const SUGGESTED = FREE_VISION_MODELS;

export function VisionModelSettings({
  value,
  saving,
  onSave,
}: {
  value: string;
  saving: boolean;
  onSave: (model: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  function commit() {
    const model = draft.trim();
    if (model && model !== value) onSave(model);
    else setDraft(value);
  }

  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-paper-400">OpenRouter model id{saving ? " · saving..." : ""}</span>
      <input
        value={draft}
        list="vision-models"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
        spellCheck={false}
        className="rounded-lg border border-ink-600 bg-ink-800 px-3 py-2 text-sm font-mono text-paper-200 outline-none focus:border-brass-400/60"
      />
      <datalist id="vision-models">
        {SUGGESTED.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
    </label>
  );
}
