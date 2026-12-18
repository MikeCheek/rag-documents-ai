"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import { Brain, ChevronDown, ChevronRight, Wrench, CheckCircle2, XCircle, MessageCircle, Sparkles, Clock, ShieldQuestion } from "lucide-react";
import { activitySummary, agentStatus, prettyToolName, timelineSegments } from "@/lib/agent-status";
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

  // Shown as a card under the answer (ApprovalCard).
  if (step.type === "approval") return null;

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
    <div className="flex items-start gap-2 py-1">
      <Brain size={13} className="text-brass-300 mt-0.5 shrink-0 motion-safe:animate-pulse" />
      <p
        className="text-xs italic text-paper-400 leading-relaxed whitespace-pre-wrap max-h-24 overflow-hidden flex flex-col justify-end"
        style={{ maskImage: "linear-gradient(to bottom, transparent, black 40%)" }}
      >
        {tail}
      </p>
    </div>
  );
}

/** The agent's live status: a playful verb that changes, what's actually happening, and the time. */
export function AgentStatusLine({ stage, detail }: { stage?: string; detail?: string }) {
  const status = agentStatus(stage, detail);
  const [tick, setTick] = useState(0);
  const [since, setSince] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const key = `${stage}|${detail ?? ""}`;
  // A new stage starts its own clock, and its verbs from a random one.
  useEffect(() => {
    setSince(Date.now());
    setTick(Math.floor(Math.random() * 10));
  }, [key]);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const words = setInterval(() => setTick((t) => t + 1), 3200);
    return () => { clearInterval(clock); clearInterval(words); };
  }, []);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  const word = status.words.length ? status.words[tick % status.words.length] : "";

  if (status.tone === "wait") {
    return (
      <span className="flex items-center gap-1.5 text-xs font-mono text-rust-400">
        <Clock size={12} className="motion-safe:animate-pulse shrink-0" />
        <span className="truncate">{status.hint}…</span>
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs" role="status" aria-live="polite">
      <Sparkles size={12} className="text-brass-300 shrink-0 motion-safe:animate-pulse" />
      {word && (
        <span key={word} className="font-medium text-brass-300 motion-safe:animate-rise whitespace-nowrap">
          {word}…
        </span>
      )}
      {status.hint && <span className="truncate text-paper-300">{word ? "· " : ""}{status.hint}</span>}
      {seconds >= 2 && <span className="font-mono text-paper-400 tabular-nums shrink-0">{seconds}s</span>}
    </span>
  );
}

/** One run of activity between the model's words: collapsed to a summary, or live. */
function ActivityBlock({
  steps,
  live,
  liveReasoning,
  stage,
  stageDetail,
}: {
  steps: AgentStep[];
  live?: boolean;
  liveReasoning?: string;
  stage?: string;
  stageDetail?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasDetail = steps.length > 0 || !!liveReasoning;
  const failed = steps.some((s) => s.type === "tool_result" && !s.success);
  return (
    <div className={cn(
      "my-2 rounded-lg border bg-ink-800/60 overflow-hidden transition-colors",
      live ? "border-brass-400/40" : "border-ink-600"
    )}>
      <button
        type="button"
        onClick={() => hasDetail && setExpanded((e) => !e)}
        aria-expanded={hasDetail ? expanded : undefined}
        className={cn(
          "w-full flex items-center gap-1.5 px-3 py-1.5 text-left text-xs text-paper-400 transition-colors",
          hasDetail ? "hover:text-paper-200" : "cursor-default"
        )}
        title={hasDetail ? (expanded ? "Hide the details" : "Show the tools and reasoning") : undefined}
      >
        {hasDetail ? (
          expanded ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />
        ) : (
          <span className="w-3 shrink-0" />
        )}
        {live ? (
          <AgentStatusLine stage={stage} detail={stageDetail} />
        ) : (
          <span className="flex items-center gap-1.5 truncate">
            {steps.some((s) => s.type === "tool_call") ? (
              <Wrench size={12} className={cn("shrink-0", failed ? "text-rust-400" : "text-paper-400")} />
            ) : (
              <Brain size={12} className="shrink-0 text-paper-400" />
            )}
            <span className="truncate">{activitySummary(steps)}</span>
          </span>
        )}
      </button>
      {expanded && hasDetail && (
        <div className="px-3 pb-2.5 pt-0.5 border-t border-ink-700/60">
          {steps.map((step, i) => (
            <StepRow key={i} step={step} />
          ))}
          {live && liveReasoning && <LiveReasoning text={liveReasoning} />}
        </div>
      )}
    </div>
  );
}

function argumentText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

/**
 * A call to a tool that changes something (a cart, a booking), held until
 * the user decides. Shows exactly what will be sent; approving makes that
 * call in a new turn. Buttons only on the latest answer.
 */
export function ApprovalCard({
  step,
  onDecide,
}: {
  step: Extract<AgentStep, { type: "approval" }>;
  /** Present when the user can still answer (the latest answer, nothing running). */
  onDecide?: (decision: "approve" | "decline") => void;
}) {
  const { server, tool } = prettyToolName(step.name);
  const entries = Object.entries(step.arguments).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return (
    <div className="my-3 rounded-lg border border-brass-400/40 bg-brass-400/5 px-4 py-3" role="group" aria-label="Action waiting for approval">
      <div className="flex items-center gap-2 text-sm text-paper-200">
        <ShieldQuestion size={15} className="text-brass-300 shrink-0" />
        <span>
          {step.status === "pending" ? "Approve this action?" : step.status === "approved" ? "Approved" : "Declined"}
          <span className="text-paper-400"> · {server ? `${server}: ` : ""}{tool}</span>
        </span>
      </div>
      {entries.length > 0 && (
        <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-xs">
          {entries.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="font-mono text-paper-400">{key}</dt>
              <dd className="font-mono text-paper-300 break-all">{argumentText(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {step.status === "pending" && (
        onDecide ? (
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => onDecide("approve")}
              className="rounded-md bg-brass-400 px-3 py-1 text-xs font-medium text-ink-950 hover:bg-brass-300 transition-colors"
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() => onDecide("decline")}
              className="rounded-md border border-ink-500 px-3 py-1 text-xs text-paper-300 hover:border-paper-400 hover:text-paper-200 transition-colors"
            >
              Decline
            </button>
          </div>
        ) : (
          <p className="mt-2 text-xs text-paper-400">Not answered. Ask again to get a new approval.</p>
        )
      )}
    </div>
  );
}

/** The model's own words between rounds of tools: part of the answer. */
function Narration({ content }: { content: string }) {
  return (
    <div className="prose-answer text-[15px] text-paper-300 leading-relaxed my-1">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
        {normalizeMathDelimiters(content)}
      </ReactMarkdown>
    </div>
  );
}

/**
 * The agent's turn as it happened: its own words, and between them the
 * rounds of activity (collapsed, with a summary). While it works, the
 * latest round shows what it's doing instead of its raw reasoning, which
 * stays one click away.
 */
export function AgentTimeline({
  steps,
  live,
  answering,
  liveReasoning,
  stage,
  stageDetail,
}: {
  steps: AgentStep[];
  /** The turn is still running. */
  live?: boolean;
  /** Text is streaming in below the timeline right now. */
  answering?: boolean;
  liveReasoning?: string;
  stage?: string;
  stageDetail?: string;
}) {
  const segments = timelineSegments(steps);
  const working = !!live && !answering;
  const last = segments[segments.length - 1];
  // The live status joins the latest round of activity, or starts a new one
  // after the model's words.
  const liveIndex = working && last?.kind === "activity" ? segments.length - 1 : -1;
  return (
    <div className="mb-2">
      {segments.map((segment, i) =>
        segment.kind === "text" ? (
          <Narration key={i} content={segment.content} />
        ) : (
          <ActivityBlock
            key={i}
            steps={segment.steps}
            live={i === liveIndex}
            liveReasoning={i === liveIndex ? liveReasoning : undefined}
            stage={stage}
            stageDetail={stageDetail}
          />
        )
      )}
      {working && liveIndex === -1 && (
        <ActivityBlock key={segments.length} steps={[]} live liveReasoning={liveReasoning} stage={stage} stageDetail={stageDetail} />
      )}
    </div>
  );
}
