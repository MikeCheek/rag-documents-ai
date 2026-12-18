"use client";

import { SentFiles } from "./AttachFiles";
import { SentImageChip } from "./ImageAttach";
import { createContext, memo, useContext, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { remarkCallouts } from "@/lib/rich/callouts";
import { ChartBlock } from "./rich/ChartBlock";
import { MermaidDiagram } from "./rich/MermaidDiagram";
import { CodeBlock } from "./rich/CodeBlock";
import { SandboxFigures } from "./rich/SandboxFigures";
import "highlight.js/styles/github-dark.css";
import { AlertTriangle, CornerDownRight, Bot, BookOpen, Clock, Copy, Check, Pencil, ChevronLeft, ChevronRight, Library, Leaf } from "lucide-react";
import type { AgentOptions, ChatMessage, CitationCheck, RetrievalCheck, Source, WebSource } from "@/types";
import { normalizeMathDelimiters } from "@/lib/markdown";
import { PipelineStatus } from "./PipelineStatus";
import { AgentTimeline, ApprovalCard } from "./AgentSteps";
import { WebSources, type AddToShelfResult } from "./WebSources";
import { SpeakButton } from "./SpeakButton";
import { cn, formatDuration, formatClockTime, formatPages } from "@/lib/utils";
import "katex/dist/katex.min.css";

// Groups citation chips by document, so a document cited via several
// passages shows as one chip with several numbered badges instead of the
// document name repeated once per passage — the more sources an answer
// has, the more this matters (an Agent-mode answer with 50 sources from
// 15 documents should read as 15 chips, not 50).
function groupSourcesByDocument(
  sources: Source[]
): { documentId: string; documentName: string; indices: number[] }[] {
  const order: string[] = [];
  const groups = new Map<string, { documentName: string; indices: number[] }>();

  sources.forEach((s, i) => {
    if (!groups.has(s.documentId)) {
      groups.set(s.documentId, { documentName: s.documentName, indices: [] });
      order.push(s.documentId);
    }
    groups.get(s.documentId)!.indices.push(i);
  });

  return order.map((documentId) => ({ documentId, ...groups.get(documentId)! }));
}

// Turn "[1]" style citation markers into markdown links (#cite-1) so
// react-markdown renders them, then we intercept those links below and
// render them as clickable citation badges instead. Math delimiters are
// normalized first so this never runs on raw LaTeX brace/bracket syntax.
function prepareContent(text: string): string {
  return normalizeMathDelimiters(text).replace(/\[(\d+)\]/g, "[$1](#cite-$1)");
}

function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can fail (insecure context, permissions, etc.) —
      // fail silently; the button just won't show a confirmation.
    }
  }

  return (
    <button
      onClick={copy}
      className={cn(
        "p-1 rounded hover:bg-ink-700 text-paper-400 hover:text-paper-200 transition-colors",
        className
      )}
      aria-label="Copy message"
      title="Copy"
    >
      {copied ? <Check size={13} className="text-teal-400" /> : <Copy size={13} />}
    </button>
  );
}

function formatEnergyShort(wh: number): string {
  if (wh >= 1000) return `${(wh / 1000).toFixed(2)} kWh`;
  if (wh >= 1) return `${wh.toFixed(wh >= 10 ? 0 : 1)} Wh`;
  return `${(wh * 1000).toFixed(0)} mWh`;
}

function formatCo2Short(g: number): string {
  if (g >= 1000) return `${(g / 1000).toFixed(2)} kg`;
  if (g >= 1) return `${g.toFixed(g >= 10 ? 0 : 1)} g`;
  return `${(g * 1000).toFixed(0)} mg`;
}

function ModeBadge({
  mode,
  apiCallCount,
  durationMs,
  createdAt,
  agentOptions,
  energy,
}: {
  mode: "rag" | "agent";
  apiCallCount?: number;
  durationMs?: number;
  createdAt?: string;
  agentOptions?: AgentOptions | null;
  energy?: { wh: number; co2g: number } | null;
}) {
  const isAgent = mode === "agent";
  const deepThinking = agentOptions?.deepThinking ?? false;
  const deepResearch = agentOptions?.deepResearch ?? false;
  return (
    <div className="flex items-center gap-2.5 mb-1.5 text-[10px] uppercase tracking-wide text-paper-400 flex-wrap">
      <span className="flex items-center gap-1">
        {isAgent ? <Bot size={11} className="text-brass-300" /> : <BookOpen size={11} />}
        {isAgent ? "Agent" : "RAG"}
      </span>
      {isAgent && deepThinking && (
        <span
          className="normal-case text-brass-300/90"
          title={
            agentOptions?.thinking === "native"
              ? "The model reasoned before answering."
              : agentOptions?.thinking === "review"
                ? "This model doesn't reason on its own, so its draft was reviewed against the sources and revised."
                : undefined
          }
        >
          Deep thinking
          {agentOptions?.thinking === "native" ? " · reasoned" : agentOptions?.thinking === "review" ? " · draft reviewed" : ""}
        </span>
      )}
      {isAgent && deepResearch && (
        <span className="normal-case text-teal-400">Deep research</span>
      )}
      {typeof apiCallCount === "number" && (
        <span className="normal-case text-paper-400/80">
          {apiCallCount} LLM call{apiCallCount === 1 ? "" : "s"}
        </span>
      )}
      {typeof durationMs === "number" && (
        <span className="normal-case text-paper-400/80 flex items-center gap-1">
          <Clock size={10} />
          {formatDuration(durationMs)}
        </span>
      )}
      {createdAt && (
        <span className="normal-case text-paper-400/60">{formatClockTime(createdAt)}</span>
      )}
      {energy && energy.wh > 0 && (
        <span
          className="normal-case text-paper-400/80 flex items-center gap-1"
          title="Electricity measured for this answer (the local model's busy time and cloud tokens), and its CO₂ at your grid's intensity. The Ledger has the details."
        >
          <Leaf size={10} />
          {formatEnergyShort(energy.wh)} · {formatCo2Short(energy.co2g)} CO₂
        </span>
      )}
      {isAgent && agentOptions?.traceUrl && (
        <a
          href={agentOptions.traceUrl}
          target="_blank"
          rel="noreferrer"
          className="normal-case text-paper-400/80 underline decoration-dotted hover:text-paper-200"
          title="Every model call and tool call of this answer, in Langfuse"
        >
          Trace
        </a>
      )}
    </div>
  );
}

function MessageBubbleView({
  message,
  onCiteClick,
  isLastUserMessage,
  isEditing,
  editDisabled,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  versionCount,
  versionIndex,
  onPrevVersion,
  onNextVersion,
  isSpeaking,
  onToggleSpeak,
  isOnShelf,
  onAddToShelf,
  showFollowUps,
  onFollowUp,
  onApproval,
}: {
  message: ChatMessage;
  /** Present on the latest answer while nothing runs: answers its approval cards. */
  onApproval?: (stepId: string, decision: "approve" | "decline") => void;
  onCiteClick: (index: number) => void;
  /** Only the latest answer shows its suggested next questions. */
  showFollowUps?: boolean;
  onFollowUp?: (question: string) => void;
  isLastUserMessage?: boolean;
  isEditing?: boolean;
  editDisabled?: boolean;
  onStartEdit?: () => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (text: string) => void;
  versionCount?: number;
  versionIndex?: number;
  onPrevVersion?: () => void;
  onNextVersion?: () => void;
  isSpeaking?: boolean;
  onToggleSpeak?: () => void;
  isOnShelf?: (url: string) => boolean;
  onAddToShelf?: (source: WebSource) => Promise<AddToShelfResult>;
}) {
  const isUser = message.role === "user";
  const editRef = useRef<HTMLTextAreaElement>(null);
  // Hooks run on every render, before the early return for questions.
  const sourceCount = message.sources?.length ?? 0;
  // The latest onCiteClick without changing the context value on every
  // render (the parent passes a new arrow each time).
  const citeRef = useRef(onCiteClick);
  citeRef.current = onCiteClick;
  const isStreaming = !!message.isStreaming;
  const bubbleContext = useMemo(
    () => ({ sourceCount, isStreaming, onCiteClick: (i: number) => citeRef.current(i) }),
    [sourceCount, isStreaming]
  );

  if (isUser) {
    if (isEditing) {
      return (
        <div className="flex flex-col items-end animate-rise">
          <div className="max-w-[85%] w-full rounded-2xl rounded-tr-sm bg-ink-700 p-2">
            <textarea
              ref={editRef}
              autoFocus
              defaultValue={message.content}
              rows={Math.min(10, Math.max(2, message.content.split("\n").length + 1))}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  onCancelEdit?.();
                } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  onSaveEdit?.(editRef.current?.value ?? "");
                }
              }}
              className="w-full resize-none bg-transparent text-[15px] text-paper-200 outline-none px-2 py-1.5"
            />
            <div className="flex justify-end gap-2 px-1 pb-1">
              <button
                onClick={onCancelEdit}
                className="text-xs text-paper-400 hover:text-paper-200 px-2 py-1 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => onSaveEdit?.(editRef.current?.value ?? "")}
                className="text-xs bg-brass-400 text-ink-950 rounded-lg px-2.5 py-1 hover:bg-brass-300 transition-colors"
              >
                Save &amp; resend
              </button>
            </div>
          </div>
          <span className="text-[10px] text-paper-400/60 mt-1 mr-1">
            This creates a new version — the old message and its reply stay saved, reachable from "Edited" once you're done.
          </span>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-end animate-rise group">
        {message.files && message.files.length > 0 && <SentFiles files={message.files} />}
        {message.attachment && (
          <SentImageChip
            name={message.attachment.name}
            description={message.attachment.description}
            previewUrl={message.attachment.previewUrl}
          />
        )}
        <div className="flex items-center gap-1">
          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
            {isLastUserMessage && !editDisabled && (
              <button
                onClick={onStartEdit}
                className="p-1 rounded hover:bg-ink-700 text-paper-400 hover:text-paper-200 transition-colors"
                aria-label="Edit message"
                title="Edit and resend"
              >
                <Pencil size={13} />
              </button>
            )}
            <CopyButton text={message.content} />
          </div>
          <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-sm bg-ink-700 px-4 py-2.5 text-[15px] text-paper-200">
            {message.content}
          </div>
        </div>
        {message.documentScope && message.documentScope.length > 0 && (
          <div
            className="flex items-center gap-1 mt-1 mr-1 text-[10px] text-brass-300/90 max-w-[75%]"
            title={message.documentScope.map((d) => d.name).join("\n")}
          >
            <Library size={10} className="shrink-0" />
            <span className="truncate">
              Searched in{" "}
              {message.documentScope.length <= 2
                ? message.documentScope.map((d) => d.name).join(", ")
                : `${message.documentScope[0].name} and ${message.documentScope.length - 1} more`}
            </span>
          </div>
        )}
        {message.editGroupId && typeof versionIndex === "number" && versionCount ? (
          <div className="flex items-center gap-1 mt-1 mr-1 text-[10px] text-paper-400/70">
            <span>Edited</span>
            <button
              onClick={onPrevVersion}
              disabled={versionIndex <= 0}
              className="p-0.5 rounded hover:bg-ink-700 hover:text-paper-200 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              aria-label="Previous version"
              title="Previous version"
            >
              <ChevronLeft size={11} />
            </button>
            <span className="font-mono">
              {versionIndex + 1}/{versionCount}
            </span>
            <button
              onClick={onNextVersion}
              disabled={versionIndex >= versionCount - 1}
              className="p-0.5 rounded hover:bg-ink-700 hover:text-paper-200 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              aria-label="Next version"
              title="Next version"
            >
              <ChevronRight size={11} />
            </button>
          </div>
        ) : (
          message.createdAt && (
            <span className="text-[10px] text-paper-400/60 mt-1 mr-1">
              {formatClockTime(message.createdAt)}
            </span>
          )
        )}
      </div>
    );
  }

  const isAgent = message.mode === "agent";
  const agentSteps = message.agentSteps ?? [];
  const hasSteps = agentSteps.length > 0;
  // RAG answers show the pipeline's stage until text arrives; the agent's
  // timeline shows its own live status.
  const showStageOnly = !isAgent && message.isStreaming && !message.content && message.stage;


  return (
    <div className="flex justify-start animate-rise group">
      <div className="w-full sm:max-w-[80%]">
        <div className="border-l-2 border-brass-400/50 pl-3 sm:pl-4">
          {message.error ? (
            <div className="flex items-start gap-2 text-rust-400 text-sm">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <p>{message.error}</p>
            </div>
          ) : (
            <>
              {message.mode && (
                <ModeBadge
                  mode={message.mode}
                  apiCallCount={message.apiCallCount}
                  durationMs={message.durationMs}
                  createdAt={message.createdAt}
                  agentOptions={message.agentOptions}
                  energy={message.energy}
                />
              )}

              {showStageOnly ? (
                <PipelineStatus stage={message.stage!} detail={message.stageDetail} kind="chat" />
              ) : (
                <>
                  {isAgent && (hasSteps || message.isStreaming) && (
                    <AgentTimeline
                      steps={agentSteps}
                      live={message.isStreaming}
                      answering={!!message.content}
                      liveReasoning={message.liveReasoning}
                      stage={message.stage}
                      stageDetail={message.stageDetail}
                    />
                  )}
                  {isAgent && message.isStreaming && message.content && message.stage === "reviewing" && (
                    <p className="mb-2 text-xs text-brass-300 font-mono animate-pulse">
                      Reviewing this draft against the sources...
                    </p>
                  )}

                  <div className="prose-answer text-[15px] text-paper-200 leading-relaxed">
                    <BubbleContext.Provider value={bubbleContext}>
                      <ReactMarkdown
                        remarkPlugins={REMARK_PLUGINS}
                        rehypePlugins={REHYPE_PLUGINS}
                        components={MARKDOWN_COMPONENTS}
                      >
                        {prepareContent(message.content)}
                      </ReactMarkdown>
                    </BubbleContext.Provider>
                    {message.isStreaming && (!isAgent || message.content) && (
                      <span className="inline-block w-1.5 h-4 bg-brass-400 align-middle ml-0.5 animate-blink" />
                    )}
                  </div>

                  {!message.isStreaming && message.retrievalCheck && (
                    <RetrievalCheckNotice check={message.retrievalCheck} />
                  )}

                  {sourceCount > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-paper-400 mr-1">Sources</span>
                      {groupSourcesByDocument(message.sources!).map((group) => {
                        const MAX_BADGES = 6;
                        const shown = group.indices.slice(0, MAX_BADGES);
                        const overflow = group.indices.length - shown.length;
                        return (
                          <div
                            key={group.documentId}
                            className="flex items-center gap-1.5 rounded-full border border-ink-600 hover:border-brass-400/60 bg-ink-800 pl-1 pr-2.5 py-0.5 transition-colors"
                          >
                            <div className="flex items-center gap-0.5">
                              {shown.map((idx) => (
                                <button
                                  key={idx}
                                  onClick={() => onCiteClick(idx)}
                                  title={formatPages(message.sources![idx].pageStart, message.sources![idx].pageEnd) ?? undefined}
                                  className="flex items-center justify-center h-4 w-4 rounded-full border border-brass-400/60 text-brass-300 text-[10px] font-mono hover:bg-brass-400/10 transition-colors"
                                >
                                  {idx + 1}
                                </button>
                              ))}
                              {overflow > 0 && (
                                <span className="text-[10px] text-paper-400 font-mono px-0.5">
                                  +{overflow}
                                </span>
                              )}
                            </div>
                            <button
                              onClick={() => onCiteClick(group.indices[0])}
                              className="max-w-[140px] truncate text-xs text-paper-300 hover:text-paper-200 transition-colors"
                            >
                              {group.documentName}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {isAgent && message.agentSteps && !message.isStreaming && <SandboxFigures steps={message.agentSteps} />}

                  {isAgent && !message.isStreaming && agentSteps.map((step) =>
                    step.type === "approval" ? (
                      <ApprovalCard
                        key={step.id}
                        step={step}
                        onDecide={onApproval ? (decision) => onApproval(step.id, decision) : undefined}
                      />
                    ) : null
                  )}

                  {isAgent && message.webSources && message.webSources.length > 0 && onAddToShelf && (
                    <WebSources
                      sources={message.webSources}
                      streaming={message.isStreaming}
                      isOnShelf={isOnShelf ?? (() => false)}
                      onAddToShelf={onAddToShelf}
                    />
                  )}

                  {!message.isStreaming && message.citationCheck && message.citationCheck.issues.length > 0 && (
                    <CitationCheckNotice check={message.citationCheck} />
                  )}

                  {showFollowUps && onFollowUp && (
                    <FollowUps
                      questions={message.followUps ?? []}
                      loading={!!message.followUpsLoading}
                      onPick={onFollowUp}
                    />
                  )}

                  {!message.isStreaming && (
                    <div
                      className={cn(
                        "flex items-center gap-0.5 mt-2 transition-opacity",
                        isSpeaking ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                      )}
                    >
                      <CopyButton text={message.content} />
                      {onToggleSpeak && (
                        <SpeakButton isSpeaking={!!isSpeaking} onToggle={onToggleSpeak} />
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const ISSUE_LABEL: Record<CitationCheck["issues"][number]["kind"], string> = {
  missing_source: "Cites a missing source",
  numbers_not_found: "Figure not in source",
  weak_support: "Weakly supported",
};

/**
 * Statements whose citations didn't hold up to an automatic check
 * (lib/rag/citation-check.ts). Collapsed by default: a prompt to look,
 * not a verdict.
 */
// Shown only when the check found a gap, or had to search twice: a "yes"
// on the first try is the normal case and needs no note.
function RetrievalCheckNotice({ check }: { check: RetrievalCheck }) {
  if (check.verdict === "yes" && !check.retried) return null;
  const text =
    check.verdict === "no"
      ? "Your documents don't seem to cover this question"
      : check.verdict === "partly"
        ? "Your documents only partly cover this question"
        : "Found after a second, reworded search";
  const how =
    check.method === "model"
      ? "Checked by asking the model whether the passages answer the question."
      : "Judged from how well the passages matched the question.";
  return (
    <div
      className={cn(
        "mt-2 rounded-md border px-2.5 py-1.5 text-xs flex items-start gap-1.5",
        check.verdict === "yes" ? "border-ink-600 text-paper-400" : "border-brass-400/30 bg-brass-400/5 text-brass-300"
      )}
      title={how}
    >
      <AlertTriangle size={12} className={cn("shrink-0 mt-0.5", check.verdict === "yes" && "hidden")} />
      <span>
        {text}
        {check.missing ? <span className="text-paper-400">: missing {check.missing}</span> : null}
        {check.retried && check.verdict !== "yes" ? (
          <span className="text-paper-400"> (a second, reworded search didn't find more)</span>
        ) : null}
      </span>
    </div>
  );
}

function CitationCheckNotice({ check }: { check: CitationCheck }) {
  const [open, setOpen] = useState(false);
  const n = check.issues.length;
  return (
    <div className="mt-2 rounded-md border border-brass-400/30 bg-brass-400/5 text-xs">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left text-brass-300 hover:text-brass-200"
      >
        <AlertTriangle size={12} className="shrink-0" />
        {n} statement{n === 1 ? "" : "s"} to double-check against {n === 1 ? "its" : "their"} sources
        {open ? <ChevronLeft size={12} className="ml-auto -rotate-90" /> : <ChevronRight size={12} className="ml-auto rotate-90" />}
      </button>
      {open && (
        <ul className="px-2.5 pb-2 flex flex-col gap-2">
          {check.issues.map((issue, i) => (
            <li key={i} className="text-paper-300">
              <span className="text-paper-200">&ldquo;{issue.sentence}&rdquo;</span>{" "}
              <span className="font-mono text-paper-400">{issue.citations.map((c) => `[${c}]`).join("")}</span>
              <span className="block text-paper-400 mt-0.5">
                {ISSUE_LABEL[issue.kind]}: {issue.detail}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The markdown renderers live outside the component, so they keep the same
// identity across renders: defined inline, every re-render of the chat
// (typing in the prompt box, another message streaming) gave React new
// component types, which remounted every diagram and chart, redrawing them
// from a placeholder. The per-message values they need come from context.
const BubbleContext = createContext<{
  sourceCount: number;
  onCiteClick: (index: number) => void;
  isStreaming: boolean;
}>({ sourceCount: 0, onCiteClick: () => {}, isStreaming: false });

const MARKDOWN_COMPONENTS: Components = {
  // Only images from the user's own documents (find_images): an answer
  // can't make the browser load an outside address.
  img: function AnswerImage({ src, alt }) {
    const ok = typeof src === "string" && /^\/api\/documents\/[0-9a-f-]{36}\/images\/[0-9a-f-]{36}$/i.test(src);
    if (!ok) return alt ? <span className="text-paper-400">[{alt}]</span> : null;
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block my-3 not-prose">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt ?? ""}
          loading="lazy"
          className="max-h-[420px] max-w-full rounded-lg border border-ink-600 bg-paper-50 object-contain"
        />
        {alt && <span className="mt-1 block text-xs text-paper-400">{alt}</span>}
      </a>
    );
  },
  a: function Link({ href, children }) {
    const { sourceCount, onCiteClick } = useContext(BubbleContext);
    if (href?.startsWith("#cite-")) {
      const n = parseInt(href.replace("#cite-", ""), 10);
      const valid = n >= 1 && n <= sourceCount;
      return (
        <button
          onClick={() => valid && onCiteClick(n - 1)}
          className={cn(
            "inline-flex items-center justify-center h-[18px] min-w-[18px] px-1 rounded-full border text-[10px] font-mono align-super mx-0.5 -translate-y-px transition-colors",
            valid
              ? "border-brass-400/70 text-brass-300 hover:bg-brass-400/10 cursor-pointer"
              : "border-ink-600 text-paper-400"
          )}
        >
          {n}
        </button>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer" className="underline">
        {children}
      </a>
    );
  },
  table: ({ children }) => (
    <div className="overflow-x-auto -mx-1 px-1">
      <table>{children}</table>
    </div>
  ),
  // Fenced blocks: ```chart and ```mermaid become visuals, everything
  // else a highlighted code block with a copy button.
  pre: function Pre({ node, children }) {
  const { isStreaming } = useContext(BubbleContext);
    const code = node?.children?.[0] as any;
    const classes: string[] = code?.properties?.className ?? [];
    const language = classes.find((c) => String(c).startsWith("language-"))?.slice("language-".length);
    const raw = hastText(code);
    if (language === "chart") return <ChartBlock source={raw} streaming={isStreaming} />;
    if (language === "mermaid") return <MermaidDiagram source={raw} streaming={isStreaming} />;
    return (
      <CodeBlock language={language} raw={raw}>
        {children}
      </CodeBlock>
    );
  },
  blockquote: ({ node, children }) => {
    const kind = (node?.properties as any)?.dataCallout as string | undefined;
    if (!kind) return <blockquote>{children}</blockquote>;
    return (
      <div className={`callout callout-${kind}`} role="note">
        <p className="callout-title">{CALLOUT_TITLE[kind] ?? kind}</p>
        {children}
      </div>
    );
  },
};

/**
 * Messages only re-render when something they show changes. Typing in the
 * prompt box re-renders the chat on every keystroke, and re-parsing every
 * answer's markdown (math, code highlighting, diagrams) each time made
 * typing lag by most of a second on a phone. Callbacks are ignored: the
 * chat passes new ones each render but routes them to its latest state,
 * so an older one still does the right thing. isOnShelf is compared,
 * since what it returns is shown.
 */
export const MessageBubble = memo(MessageBubbleView, (prev, next) => {
  for (const key of Object.keys({ ...prev, ...next }) as (keyof typeof prev)[]) {
    const a = prev[key];
    const b = next[key];
    if (typeof a === "function" && typeof b === "function" && key !== "isOnShelf") continue;
    if (!Object.is(a, b)) return false;
  }
  return true;
});

const REMARK_PLUGINS = [remarkGfm, remarkMath, remarkCallouts];
const REHYPE_PLUGINS: any[] = [rehypeKatex, [rehypeHighlight, { plainText: ["chart", "mermaid"] }]];

/** Suggested next questions, as buttons that ask them. */
function FollowUps({ questions, loading, onPick }: { questions: string[]; loading: boolean; onPick: (q: string) => void }) {
  if (!loading && questions.length === 0) return null;
  return (
    <div className="mt-4 flex flex-col items-start gap-1.5" aria-label="Suggested follow-up questions" aria-busy={loading}>
      {loading
        ? [0, 1, 2].map((i) => (
            <div key={i} className={cn("h-8 rounded-full bg-ink-800 border border-ink-700 animate-pulse", ["w-64", "w-56", "w-72"][i])} />
          ))
        : questions.map((q) => (
            <button
              key={q}
              onClick={() => onPick(q)}
              className="group/fu flex items-center gap-2 max-w-full rounded-full border border-ink-600 bg-ink-850 px-3 py-1.5 text-left text-sm text-paper-300 hover:border-brass-400/60 hover:text-paper-100 transition-colors"
            >
              <CornerDownRight size={13} className="shrink-0 text-paper-400 group-hover/fu:text-brass-300" />
              <span className="min-w-0">{q}</span>
            </button>
          ))}
    </div>
  );
}

const CALLOUT_TITLE: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

/** Plain text of a hast node (a code block's source, before highlighting spans). */
function hastText(node: any): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}
