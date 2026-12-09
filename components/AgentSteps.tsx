"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import { Brain, ChevronDown, ChevronRight, Wrench, CheckCircle2, XCircle, MessageCircle } from "lucide-react";
import type { AgentStep } from "@/types";
import { normalizeMathDelimiters } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import "katex/dist/katex.min.css";

function StepRow({ step }: { step: AgentStep }) {
  if (step.type === "message") {
    return (
      <div className="flex items-start gap-2 py-1">
        <MessageCircle size={13} className="text-paper-400 mt-0.5 shrink-0" />
        <div className="text-xs text-paper-300 leading-relaxed prose-answer">
          <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
            {normalizeMathDelimiters(step.content)}
          </ReactMarkdown>
        </div>
      </div>
    );
  }

  if (step.type === "reasoning") {
    return <ReasoningRow content={step.content} />;
  }

  if (step.type === "tool_call") {
    const argsPreview = Object.entries(step.arguments)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join(", ");
    return (
      <div className="flex items-start gap-2 py-1">
        <Wrench size={13} className="text-brass-300 mt-0.5 shrink-0" />
        <p className="text-xs text-paper-300 leading-relaxed">
          <span className="font-mono text-brass-300">{step.name}</span>
          {argsPreview && <span className="text-paper-400">({argsPreview})</span>}
        </p>
      </div>
    );
  }

  // tool_result
  const Icon = step.success ? CheckCircle2 : XCircle;
  return (
    <div className="flex items-start gap-2 py-1">
      <Icon size={13} className={cn("mt-0.5 shrink-0", step.success ? "text-teal-400" : "text-rust-400")} />
      <p className="text-xs text-paper-400 leading-relaxed line-clamp-3">
        {step.result.slice(0, 300)}
        {step.result.length > 300 ? "…" : ""}
        <span className="text-paper-400/70"> ({step.durationMs}ms)</span>
      </p>
    </div>
  );
}

/** One round of the model's reasoning: a two-line preview that expands. */
function ReasoningRow({ content }: { content: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-start gap-2 py-1">
      <Brain size={13} className="text-paper-400 mt-0.5 shrink-0" />
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "text-left text-xs italic text-paper-400 leading-relaxed whitespace-pre-wrap hover:text-paper-300 transition-colors",
          !open && "line-clamp-2"
        )}
        title={open ? "Collapse" : "Show all reasoning"}
      >
        {content}
      </button>
    </div>
  );
}

/** Reasoning as it streams in: the latest few lines, fading in from the top. */
export function LiveReasoning({ text }: { text: string }) {
  const tail = text.length > 600 ? `…${text.slice(-600)}` : text;
  return (
    <div className="mb-3 flex items-start gap-2 rounded-lg border border-ink-600 bg-ink-800/60 px-3 py-2">
      <Brain size={13} className="text-brass-300 mt-0.5 shrink-0 animate-pulse" />
      <p
        className="text-xs italic text-paper-400 leading-relaxed whitespace-pre-wrap max-h-24 overflow-hidden flex flex-col justify-end"
        style={{ maskImage: "linear-gradient(to bottom, transparent, black 40%)" }}
      >
        {tail}
      </p>
    </div>
  );
}

export function AgentSteps({ steps, live }: { steps: AgentStep[]; live?: boolean }) {
  const [expanded, setExpanded] = useState(!!live);

  if (steps.length === 0) return null;

  const toolCallCount = steps.filter((s) => s.type === "tool_call").length;
  const reasoned = steps.some((s) => s.type === "reasoning");
  const summary =
    toolCallCount > 0
      ? `${toolCallCount} tool call${toolCallCount === 1 ? "" : "s"}${reasoned ? ", with reasoning" : ""}`
      : reasoned
        ? "reasoning"
        : `${steps.length} note${steps.length === 1 ? "" : "s"}`;

  return (
    <div className="mb-3 rounded-lg border border-ink-600 bg-ink-800/60 overflow-hidden">
      <button
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center gap-1.5 px-3 py-1.5 text-xs text-paper-400 hover:text-paper-200 transition-colors"
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {live ? "Thinking..." : `Thinking (${summary})`}
      </button>
      {expanded && (
        <div className="px-3 pb-2.5 pt-0.5 border-t border-ink-700/60">
          {steps.map((step, i) => (
            <StepRow key={i} step={step} />
          ))}
        </div>
      )}
    </div>
  );
}
