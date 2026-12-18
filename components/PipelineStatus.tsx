"use client";

import { useRef } from "react";
import { Clock, Shrink } from "lucide-react";
import { cn } from "@/lib/utils";

const CHAT_STAGES = [
  { key: "optimizing", label: "Reading question" },
  { key: "retrieving", label: "Searching the shelf" },
  { key: "reranking", label: "Ranking passages" },
  { key: "checking", label: "Checking passages" },
  { key: "generating", label: "Writing answer" },
];

const UPLOAD_STAGES = [
  // The upload request only reads the file; OCR, chunking and embedding
  // run in the background worker and show as progress on each document.
  { key: "reading", label: "Reading file" },
];

export function PipelineStatus({
  stage,
  detail,
  kind = "chat",
}: {
  stage: string;
  detail?: string;
  kind?: "chat" | "upload";
}) {
  const stages = kind === "chat" ? CHAT_STAGES : UPLOAD_STAGES;
  const isWaiting = stage === "rate_limited";
  // Compacting also happens outside the fixed stages: before the first.
  const isCompacting = stage === "compacting";
  // So is describing an attached image.
  const isDescribing = stage === "describing";
  const isReadingFiles = stage === "reading_files";

  // A rate-limit wait happens *between* real pipeline stages, not as one
  // of them — remembering the last real stage keeps the stepper dots
  // where they were instead of visually resetting to nothing while
  // "rate_limited" (which matches none of the fixed stage keys) is active.
  const lastRealStageRef = useRef(stage);
  if (!isWaiting && !isCompacting && !isDescribing && !isReadingFiles) lastRealStageRef.current = stage;

  const activeIndex = stages.findIndex((s) => s.key === lastRealStageRef.current);

  return (
    <div className="flex flex-col gap-2 animate-rise">
      <div className="flex items-center gap-1.5">
        {stages.map((s, i) => {
          const isDone = activeIndex > i;
          const isActive = activeIndex === i;
          return (
            <div key={s.key} className="flex items-center gap-1.5">
              <div
                className={cn(
                  "h-1.5 w-1.5 rounded-full transition-colors",
                  isDone && "bg-teal-500",
                  isActive && (isWaiting ? "bg-rust-500 animate-pulse" : "bg-brass-400 animate-blink"),
                  !isDone && !isActive && "bg-ink-600"
                )}
              />
              {i < stages.length - 1 && (
                <div
                  className={cn(
                    "h-px w-4",
                    isDone ? "bg-teal-500/60" : "bg-ink-600"
                  )}
                />
              )}
            </div>
          );
        })}
      </div>
      {isReadingFiles ? (
        <p className="text-sm text-brass-300 font-mono animate-pulse">Finding the parts of the attached files that matter</p>
      ) : isDescribing ? (
        <p className="text-sm text-brass-300 font-mono animate-pulse">Looking at the image{detail ? ` (${detail})` : ""}</p>
      ) : isCompacting ? (
        <p className="text-sm text-brass-300 font-mono flex items-center gap-1.5">
          <Shrink size={12} className="animate-pulse" />
          Compacting the conversation
          {detail ? <span className="text-paper-400/70"> ({detail})</span> : null}
        </p>
      ) : isWaiting ? (
        <p className="text-sm text-rust-400 font-mono flex items-center gap-1.5">
          <Clock size={12} className="animate-pulse" />
          {detail ?? "Waiting for rate limit..."}
        </p>
      ) : (
        <p className="text-sm text-paper-400 font-mono">
          {stages[activeIndex]?.label ?? "Working"}
          {detail ? <span className="text-paper-400/70"> ({detail})</span> : null}
        </p>
      )}
    </div>
  );
}
