"use client";

import { PendingImageChip, readImageFile, type PendingImage } from "./ImageAttach";
import { ATTACH_ACCEPT, MAX_FILES, PendingFileChip, addFileToShelf, isImageFile, readAttachment, type PendingFile } from "./AttachFiles";
import { ConversationSkeleton } from "./Skeleton";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, BookOpen, Square } from "lucide-react";
import { DocumentScopePicker } from "./DocumentScopePicker";
import { ContextGauge } from "./ContextGauge";
import { ComposerToolsButton, DeepModeChip } from "./ComposerOptions";
import { ModelSwitch } from "./ModelSwitch";
import type {
  ContextUsage,
  AgentStep,
  ChatMessage,
  ChatSummary,
  DocumentRecord,
  MessageVersion,
  Source,
  StoredChatMessage,
  WebSource,
  RetrievalCheck,
} from "@/types";
import { cn, uid } from "@/lib/utils";
import { toSpeakableText } from "@/lib/voice/speakable-text";
import { useMode } from "./ModeProvider";
import { AgentModelWarning } from "./AgentModelWarning";
import { MessageBubble } from "./MessageBubble";
import { DocumentPanel } from "./DocumentPanel";
import { VoiceInputButton } from "./VoiceInputButton";
import { DailyExtractCard } from "./DailyExtract";
import { ReviewCards } from "./ReviewCards";
import type { AddToShelfResult } from "./WebSources";

/** Same page, different #fragment = same page (matches lib/web/import.ts). */
function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    return url.toString();
  } catch {
    return raw;
  }
}

const EXAMPLE_PROMPTS = [
  "Summarize what my documents cover",
  "What are the key figures or dates mentioned in my documents?",
  "Find anything about risks or limitations in my documents",
];

function storedToChatMessage(m: StoredChatMessage): ChatMessage {
  return {
    id: String(m.id),
    role: m.role,
    content: m.content,
    mode: m.mode,
    sources: m.sources ?? undefined,
    rerankMethod: m.rerankMethod ?? undefined,
    agentSteps: m.agentSteps ?? undefined,
    apiCallCount: m.apiCallCount ?? undefined,
    durationMs: m.durationMs ?? undefined,
    editGroupId: m.editGroupId ?? undefined,
    citationCheck: m.citationCheck ?? undefined,
    documentScope: m.documentScope ?? undefined,
    agentOptions: m.agentOptions ?? undefined,
    webSources: m.webSources ?? undefined,
    retrievalCheck: m.retrievalCheck ?? undefined,
    followUps: m.followUps ?? undefined,
    attachment: m.attachment ?? undefined,
    files: m.files ?? undefined,
    energy: m.energy ?? undefined,
  };
}

export function ChatView({
  chatId,
  documents,
  onChatCreated,
  onChatTouched,
  onDocumentAdded,
}: {
  chatId: string | null;
  documents: DocumentRecord[];
  onChatCreated: (chat: ChatSummary) => void;
  onChatTouched: () => void;
  /** A web page was added to the Shelf from an answer's web sources. */
  onDocumentAdded?: (document: DocumentRecord) => void;
}) {
  const { mode, deepMode } = useMode();
  // Deep modes only run in Agent mode.
  const activeDeepMode = mode === "agent" ? deepMode : "off";
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  // The URL named a chat that doesn't exist (deleted, or a mistyped link).
  const [notFound, setNotFound] = useState(false);
  const [input, setInput] = useState("");
  // An image attached to the next question (components/ImageAttach.tsx).
  const [image, setImage] = useState<PendingImage | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  // Other files attached to the next question (components/AttachFiles.tsx).
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isBusy, setIsBusy] = useState(false);
  // Documents the next questions are limited to; empty = all of them.
  const [scope, setScope] = useState<string[]>([]);
  const [context, setContext] = useState<ContextUsage | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [activeCitation, setActiveCitation] = useState<{
    messageId: string;
    index: number;
  } | null>(null);
  // Every past version of an edited turn stays in the database, not just
  // the current one — these two caches back the "Edited · 2/3 ◀ ▶"
  // navigation. Fetched lazily per edit group, not for the whole chat at
  // once, since most messages are never edited.
  const [versionsByGroup, setVersionsByGroup] = useState<Record<string, MessageVersion[]>>({});
  const [versionIndexByGroup, setVersionIndexByGroup] = useState<Record<string, number>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Set right before we learn a new chat's id from our own send() call, so
  // the history-load effect below (which reacts to chatId changing) knows
  // to skip re-fetching and clobbering the message list that's actively
  // streaming in this same request.
  const skipNextHistoryLoadRef = useRef(false);
  // The in-flight request's own controller, so the send button (turned
  // into a stop button while busy) can actually cancel it — client-side
  // (stop reading the stream) and server-side (the route threads this
  // same signal into every OpenRouter/Cohere call it makes, so stopping
  // really does stop paying for tokens, not just stop watching them).
  const abortControllerRef = useRef<AbortController | null>(null);

  const readyDocs = documents.filter((d) => d.status === "ready");

  /**
   * Files picked, dropped or pasted into the composer: an image goes to
   * the vision model (one per question), anything else is read for its
   * text right away.
   */
  async function attach(list: File[]) {
    setImageError(null);
    const others: File[] = [];
    for (const file of list) {
      if (isImageFile(file)) {
        const result = await readImageFile(file);
        if (typeof result === "string") setImageError(result);
        else setImage(result);
      } else {
        others.push(file);
      }
    }
    const room = MAX_FILES - files.length;
    if (others.length > room) setImageError(`Attach at most ${MAX_FILES} files to one question.`);
    const added = others.slice(0, Math.max(0, room)).map((file): PendingFile => ({ id: uid(), file, status: "reading", shelf: "no" }));
    if (added.length === 0) return;
    setFiles((prev) => [...prev, ...added]);
    await Promise.all(
      added.map(async (item) => {
        const result = await readAttachment(item.file);
        setFiles((prev) =>
          prev.map((f) =>
            f.id !== item.id ? f
              : "error" in result ? { ...f, status: "error", error: result.error }
                : { ...f, status: "ready", text: result.text, chars: result.chars }
          )
        );
      })
    );
  }

  async function addAttachmentToShelf(id: string) {
    const item = files.find((f) => f.id === id);
    if (!item) return;
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, shelf: "adding", shelfError: undefined } : f)));
    const result = await addFileToShelf(item.file, onDocumentAdded);
    setFiles((prev) =>
      prev.map((f) =>
        f.id !== id ? f
          : "error" in result ? { ...f, shelf: "failed", shelfError: result.error }
            : { ...f, shelf: "added", documentId: result.documentId }
      )
    );
  }

  const filesReading = files.some((f) => f.status === "reading");
  // Drop documents from the scope once they're deleted.
  const activeScope = scope.filter((id) => readyDocs.some((d) => d.id === id));
  const activeMessage = messages.find((m) => m.id === activeCitation?.messageId);
  // Web pages already on the Shelf (any status but failed), for "On shelf".
  const shelfUrls = useMemo(
    () =>
      new Set(
        documents.filter((d) => d.sourceUrl && d.status !== "failed").map((d) => normalizeUrl(d.sourceUrl!))
      ),
    [documents]
  );
  // Stable while the Shelf doesn't change: messages are memoized
  // (MessageBubble) and re-render when this does.
  const isOnShelf = useCallback((url: string) => shelfUrls.has(normalizeUrl(url)), [shelfUrls]);

  // Messages are memoized (MessageBubble) and don't re-render when only
  // their callbacks change, as they do on every keystroke. So the
  // callbacks that read this component's state go through this ref, which
  // always holds the latest versions.
  const latest = useRef<{
    saveEdit: (id: string, text: string) => void | Promise<void>;
    navigateVersion: (group: string, direction: -1 | 1) => void;
    toggleSpeak: (id: string, content: string) => void;
    addToShelf: (source: WebSource) => Promise<AddToShelfResult>;
    send: (text: string) => void;
    decideApproval: (messageId: string, stepId: string, decision: "approve" | "decline") => void;
  }>(null!);

  /** Answers an approval card: marks it at once, then sends the decision as the next turn. */
  function decideApproval(messageId: string, stepId: string, decision: "approve" | "decline") {
    if (isBusy) return;
    const message = messages.find((m) => m.id === messageId);
    const step = message?.agentSteps?.find((s) => s.type === "approval" && s.id === stepId);
    if (!step || step.type !== "approval") return;
    const tool = step.name.split("__").at(-1)!.replace(/[_-]+/g, " ");
    setMessages((prev) => prev.map((m) => m.id !== messageId ? m : {
      ...m,
      agentSteps: m.agentSteps?.map((s) => s.type === "approval" && s.id === stepId
        ? { ...s, status: decision === "approve" ? "approved" as const : "declined" as const }
        : s),
    }));
    void send(decision === "approve" ? `Approved: ${tool}` : `Declined: don't ${tool}.`, undefined, { stepId, decision });
  }

  async function addToShelf(source: WebSource): Promise<AddToShelfResult> {
    try {
      const res = await fetch("/api/documents/from-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A result with a PDF behind it adds the PDF, not the page.
        body: JSON.stringify(
          source.pdfUrl
            ? { url: source.pdfUrl, title: source.title, expectPdf: true }
            : { url: source.url, title: source.title }
        ),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: json?.error ?? "Couldn't add this page." };
      if (json.document) onDocumentAdded?.(json.document as DocumentRecord);
      return { ok: true, alreadyOnShelf: !!json.alreadyOnShelf };
    } catch {
      return { ok: false, error: "Couldn't reach the server." };
    }
  }

  const lastAnswerId = useMemo(() => {
    const last = messages[messages.length - 1];
    return last?.role === "assistant" ? last.id : null;
  }, [messages]);
  const lastUserMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") return messages[i].id;
    }
    return null;
  }, [messages]);

  // Load (or clear) the message history whenever the selected chat changes.
  useEffect(() => {
    setActiveCitation(null);
    setEditingMessageId(null);
    setVersionsByGroup({});
    setVersionIndexByGroup({});
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    setSpeakingMessageId(null);

    if (skipNextHistoryLoadRef.current) {
      skipNextHistoryLoadRef.current = false;
      return;
    }

    setInput("");
    setNotFound(false);

    if (!chatId) {
      setMessages([]);
      setContext(null);
      // A new chat searches everything until told otherwise.
      setScope([]);
      return;
    }

    let cancelled = false;
    setLoadingHistory(true);

    fetch(`/api/chats/${encodeURIComponent(chatId)}`)
      .then(async (res) => {
        if (res.status === 404) {
          if (!cancelled) {
            setMessages([]);
            setNotFound(true);
          }
          return {};
        }
        return res.json();
      })
      .then((json: { messages?: StoredChatMessage[]; context?: ContextUsage | null }) => {
        if (cancelled || !json.messages) return;
        scrollPending.current = "auto";
        setMessages(json.messages.map(storedToChatMessage));
        setContext(json.context ?? null);
        // Reopening a chat restores the "Search in" choice its last
        // question used, so follow-ups stay in the same documents.
        const lastUser = [...json.messages].reverse().find((m) => m.role === "user");
        setScope(lastUser?.documentScope?.map((d) => d.id) ?? []);
      })
      .catch(() => { })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });

    return () => {
      cancelled = true;
    };
  }, [chatId]);

  // The input grows with its text (up to max-h-48, then scrolls).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

  // Scrolls to the end only when asked: on opening a chat and on sending a
  // question. Not while an answer streams in, so earlier messages can be
  // read during a long answer without being pulled back down.
  const scrollPending = useRef<ScrollBehavior | null>(null);
  // The chat doesn't follow a streaming answer; this shows a button back
  // down once the reader is more than a screenful-ish above the end.
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const checkAway = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setAwayFromBottom(el.scrollHeight - el.scrollTop - el.clientHeight > 240);
  }, []);
  // Content grows without a scroll event while an answer streams.
  useEffect(checkAway, [messages, loadingHistory, checkAway]);
  const jumpToLatest = () => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !scrollPending.current || loadingHistory) return;
    el.scrollTo({ top: el.scrollHeight, behavior: scrollPending.current });
    scrollPending.current = null;
  }, [messages, loadingHistory]);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    };
  }, []);

  // Any message currently showing an edit_group_id gets its version list
  // fetched in the background — cheap (most chats have none), and means
  // the "2/3" count is already there the first time someone looks,
  // rather than only appearing after a click.
  useEffect(() => {
    if (!chatId) return;
    const groupIds = new Set(
      messages.filter((m) => m.editGroupId).map((m) => m.editGroupId!)
    );
    groupIds.forEach((editGroupId) => {
      if (versionsByGroup[editGroupId]) return;
      fetch(`/api/chats/${chatId}/messages/versions/${editGroupId}`)
        .then((res) => res.json())
        .then((json: { versions?: MessageVersion[] }) => {
          if (!json.versions?.length) return;
          setVersionsByGroup((prev) => ({ ...prev, [editGroupId]: json.versions! }));
          setVersionIndexByGroup((prev) =>
            editGroupId in prev ? prev : { ...prev, [editGroupId]: json.versions!.length - 1 }
          );
        })
        .catch(() => { });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, chatId]);

  /**
   * `approval` answers an approval card on the latest answer: the server
   * records the decision and, when approved, makes exactly that call.
   */
  async function send(text: string, editGroupId?: string, approval?: { stepId: string; decision: "approve" | "decline" }) {
    const question = text.trim();
    if (!question || isBusy) return;
    // Files still being read would be left out: wait for them.
    if (!approval && filesReading) return;
    // Approvals belong to Agent mode, whichever mode is selected now.
    const turnMode: "rag" | "agent" = approval ? "agent" : mode;
    // A chat that turned out not to exist can't be continued: this message
    // starts a new one (and the flag is cleared, so the next message
    // continues that new chat rather than starting yet another).
    const targetChatId = notFound ? null : chatId;
    setNotFound(false);

    if (!approval) setInput("");
    setIsBusy(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const documentScope = activeScope.length
      ? readyDocs.filter((d) => activeScope.includes(d.id)).map((d) => ({ id: d.id, name: d.name }))
      : null;
    const sentImage = approval ? null : image;
    if (!approval) setImage(null);
    const sentFiles = approval ? [] : files.filter((f) => f.status === "ready" && f.text);
    if (!approval) setFiles([]);
    const userMsg: ChatMessage = {
      id: uid(),
      role: "user",
      content: question,
      mode: turnMode,
      editGroupId,
      documentScope,
      attachment: sentImage ? { name: sentImage.name, previewUrl: sentImage.dataUrl } : undefined,
      files: sentFiles.length
        ? sentFiles.map((f) => ({ name: f.file.name, chars: f.chars ?? 0, truncated: false, documentId: f.documentId ?? null }))
        : undefined,
    };
    const agentOptions =
      turnMode === "agent" && !approval
        ? { deepThinking: activeDeepMode === "thinking", deepResearch: activeDeepMode === "research" }
        : undefined;
    const assistantId = uid();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      mode: turnMode,
      agentOptions,
      isStreaming: true,
      editGroupId,
    };

    scrollPending.current = "smooth";
    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    function update(patch: Partial<ChatMessage>) {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, ...patch } : m))
      );
    }

    // Adds a step at `index`, or at the end. The model's own text before a
    // tool call is moved out of the live answer as soon as the call starts
    // (see the tool_call case below), so the copy the server sends when
    // the round ends is skipped.
    function appendStep(step: AgentStep, index?: number) {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== assistantId) return m;
          const steps = m.agentSteps ?? [];
          if (step.type === "message" && step.byModel &&
              steps.some((s) => s.type === "message" && s.byModel && s.content.trim() === step.content.trim())) return m;
          const next = [...steps];
          if (index !== undefined && index >= 0 && index <= next.length) next.splice(index, 0, step);
          else next.push(step);
          return { ...m, agentSteps: next };
        })
      );
    }

    let resolvedChatId = chatId;
    let followUpsFor: string | null = null;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: question,
          chatId: targetChatId ?? undefined,
          mode: turnMode,
          // For today's date in the agent's prompt ("next week" is relative).
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          editGroupId,
          documentIds: activeScope.length ? activeScope : undefined,
          image: sentImage ? { name: sentImage.name, mimeType: sentImage.mimeType, data: sentImage.dataUrl } : undefined,
          files: sentFiles.length
            ? sentFiles.map((f) => ({ name: f.file.name, mimeType: f.file.type, text: f.text, documentId: f.documentId }))
            : undefined,
          ...agentOptions,
          ...(approval && { approval }),
        }),
        signal: controller.signal,
      });
      if (!res.body) throw new Error("No response stream from server.");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let content = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);

          if (event.type === "chat") {
            resolvedChatId = event.chat.id;
            skipNextHistoryLoadRef.current = true;
            onChatCreated(event.chat);
          } else if (event.type === "stage") {
            update({ stage: event.stage, stageDetail: event.detail });
          } else if (event.type === "citation_check") {
            update({ citationCheck: event.citationCheck });
          } else if (event.type === "sources") {
            update({ sources: event.sources as Source[], rerankMethod: event.rerankMethod });
          } else if (event.type === "agent_step") {
            const step = event.step as AgentStep;
            // The text streamed so far this round was the model saying what
            // it's about to do: keep it in place, above the tool call.
            if (step.type === "tool_call" && content.trim()) {
              appendStep({ type: "message", content: content.trim(), byModel: true });
              content = "";
              update({ content });
            }
            appendStep(step, typeof event.index === "number" ? event.index : undefined);
            // A finished round of reasoning arrives as a step: stop showing it live.
            if ((event.step as AgentStep).type === "reasoning") update({ liveReasoning: undefined });
          } else if (event.type === "reasoning") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, liveReasoning: (m.liveReasoning ?? "") + event.text } : m
              )
            );
          } else if (event.type === "retrieval_check") {
            update({ retrievalCheck: event.retrievalCheck as RetrievalCheck | null });
          } else if (event.type === "web_sources") {
            update({ webSources: event.webSources as WebSource[] });
          } else if (event.type === "usage") {
            update({ apiCallCount: event.apiCallCount, durationMs: event.durationMs });
          } else if (event.type === "token") {
            content += event.content;
            update({ content });
          } else if (event.type === "token_reset") {
            // Agent mode: text streamed so far was preamble to a tool call.
            content = "";
            update({ content });
          } else if (event.type === "error") {
            update({ error: event.message, isStreaming: false });
          } else if (event.type === "trace") {
            setMessages((prev) => prev.map((m) => m.id === assistantId
              ? { ...m, agentOptions: { deepThinking: false, deepResearch: false, ...m.agentOptions, traceUrl: String(event.url) } }
              : m));
          } else if (event.type === "context") {
            setContext(event.context as ContextUsage);
          } else if (event.type === "done") {
            update({ isStreaming: false, liveReasoning: undefined, ...(event.energy ? { energy: event.energy } : {}), ...(event.followUps ? { followUpsLoading: true } : {}) });
            if (event.followUps && event.messageId) followUpsFor = String(event.messageId);
          }
        }
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        // A deliberate stop, not a failure — keep whatever streamed in so
        // far (already reflected via `update({ content })` above) rather
        // than showing a red error for something the user asked for.
        update({ isStreaming: false });
      } else {
        update({ error: err?.message ?? "Something went wrong.", isStreaming: false });
      }
    } finally {
      setIsBusy(false);
      abortControllerRef.current = null;
      if (resolvedChatId) onChatTouched();
    }

    // Suggested next questions, written after the answer so they never
    // delay it (lib/rag/follow-ups.ts).
    if (followUpsFor && resolvedChatId) {
      try {
        const res = await fetch(`/api/chats/${encodeURIComponent(resolvedChatId)}/follow-ups`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messageId: followUpsFor }),
        });
        const json = await res.json().catch(() => ({}));
        update({ followUps: res.ok ? json.followUps ?? [] : [], followUpsLoading: false });
      } catch {
        update({ followUps: [], followUpsLoading: false });
      }
    }
  }

  /** "Compact now" from the context gauge. Returns an error message, or null. */
  async function compactNow(): Promise<string | null> {
    if (!chatId) return null;
    try {
      const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/compact`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) return json?.error ?? "Compaction failed.";
      if (json.context) setContext(json.context);
      return json.compacted ? null : "Nothing to compact yet.";
    } catch {
      return "Compaction failed.";
    }
  }

  function stop() {
    abortControllerRef.current?.abort();
  }

  function toggleSpeak(messageId: string, content: string) {
    if (typeof window === "undefined" || !window.speechSynthesis) return;

    // Only one utterance plays at a time — starting a new one (or
    // stopping the current one) always cancels whatever's already
    // speaking, since speechSynthesis itself is a single global queue,
    // not something scoped per message.
    window.speechSynthesis.cancel();

    if (speakingMessageId === messageId) {
      setSpeakingMessageId(null);
      return;
    }

    const utterance = new SpeechSynthesisUtterance(toSpeakableText(content));
    utterance.onend = () => setSpeakingMessageId((id) => (id === messageId ? null : id));
    utterance.onerror = () => setSpeakingMessageId((id) => (id === messageId ? null : id));
    setSpeakingMessageId(messageId);
    window.speechSynthesis.speak(utterance);
  }

  async function saveEdit(messageId: string, newText: string) {
    const trimmed = newText.trim();
    setEditingMessageId(null);
    if (!trimmed) return;

    const target = messages.find((m) => m.id === messageId);
    const idx = messages.findIndex((m) => m.id === messageId);
    if (idx !== -1) {
      setMessages((prev) => prev.slice(0, idx));
    }

    let editGroupId = target?.editGroupId ?? undefined;

    if (chatId) {
      try {
        const res = await fetch(`/api/chats/${chatId}/messages/start-edit`, {
          method: "POST",
        });
        const json = await res.json();
        if (res.ok && json.editGroupId) {
          editGroupId = json.editGroupId;
          // A new version is about to exist — drop any cached list for
          // this group so it's refetched (and its index reset to
          // "latest") once the new version actually lands.
          setVersionsByGroup((prev) => {
            const next = { ...prev };
            delete next[editGroupId!];
            return next;
          });
          setVersionIndexByGroup((prev) => {
            const next = { ...prev };
            delete next[editGroupId!];
            return next;
          });
        }
      } catch {
        // Best-effort: if this fails, send() below still creates a fresh
        // pair — just not tagged as a version of the old one. The old
        // pair stays in the database either way (never deleted), so
        // nothing is lost, only the version link between them.
      }
    }

    send(trimmed, editGroupId);
  }

  function navigateVersion(editGroupId: string, direction: -1 | 1) {
    const versions = versionsByGroup[editGroupId];
    if (!versions) return;
    const current = versionIndexByGroup[editGroupId] ?? versions.length - 1;
    const target = current + direction;
    if (target < 0 || target >= versions.length) return;

    const version = versions[target];
    setMessages((prev) => {
      const userIdx = prev.findIndex((m) => m.editGroupId === editGroupId && m.role === "user");
      if (userIdx === -1) return prev;
      const next = [...prev];
      next[userIdx] = storedToChatMessage(version.userMessage);
      if (version.assistantMessage && next[userIdx + 1]?.role === "assistant") {
        next[userIdx + 1] = storedToChatMessage(version.assistantMessage);
      }
      return next;
    });

    setVersionIndexByGroup((prev) => ({ ...prev, [editGroupId]: target }));
  }

  latest.current = { saveEdit, navigateVersion, toggleSpeak, addToShelf, send, decideApproval };

  return (
    <div className="flex-1 flex min-w-0">
      <div className="flex-1 flex flex-col min-w-0">
        <div ref={scrollRef} onScroll={checkAway} className="flex-1 overflow-y-auto">
          {mode === "agent" && <AgentModelWarning />}
          {loadingHistory ? (
            <ConversationSkeleton />
          ) : notFound && messages.length === 0 ? (
            <div className="py-16 text-center">
              <p className="font-serif text-xl text-paper-200 mb-2">This chat doesn&apos;t exist</p>
              <p className="text-sm text-paper-400">
                It may have been deleted, or the link is mistyped. Ask something below to start a new chat, or{" "}
                <Link href="/" className="text-brass-300 hover:underline">
                  go to a new chat
                </Link>
                .
              </p>
            </div>
          ) : messages.length === 0 ? (
            <EmptyState
              hasDocuments={readyDocs.length > 0}
              mode={mode}
              onPick={send}
              onAskExtract={(question, documentId) => {
                // Limited to the passage's document; the question stays editable.
                setScope(documentId && readyDocs.some((d) => d.id === documentId) ? [documentId] : []);
                setInput(question);
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
            />
          ) : (
            <div className="w-full mx-auto px-3 sm:px-6 py-5 sm:py-8 flex flex-col gap-6">
              {messages.map((m) => {
                const versions = m.editGroupId ? versionsByGroup[m.editGroupId] : undefined;
                const versionIndex = m.editGroupId
                  ? versionIndexByGroup[m.editGroupId] ?? (versions ? versions.length - 1 : undefined)
                  : undefined;
                return (
                  <MessageBubble
                    key={m.id}
                    message={m}
                    onCiteClick={(index) => setActiveCitation({ messageId: m.id, index })}
                    isLastUserMessage={m.role === "user" && m.id === lastUserMessageId}
                    isEditing={editingMessageId === m.id}
                    editDisabled={isBusy}
                    onStartEdit={() => setEditingMessageId(m.id)}
                    onCancelEdit={() => setEditingMessageId(null)}
                    onSaveEdit={(text) => latest.current.saveEdit(m.id, text)}
                    versionCount={versions?.length}
                    versionIndex={versionIndex}
                    onPrevVersion={
                      m.editGroupId ? () => latest.current.navigateVersion(m.editGroupId!, -1) : undefined
                    }
                    onNextVersion={
                      m.editGroupId ? () => latest.current.navigateVersion(m.editGroupId!, 1) : undefined
                    }
                    isSpeaking={speakingMessageId === m.id}
                    onToggleSpeak={() => latest.current.toggleSpeak(m.id, m.content)}
                    isOnShelf={isOnShelf}
                    onAddToShelf={(source) => latest.current.addToShelf(source)}
                    showFollowUps={m.id === lastAnswerId && !isBusy}
                    onFollowUp={(question) => latest.current.send(question)}
                    onApproval={m.id === lastAnswerId && !isBusy
                      ? (stepId, decision) => latest.current.decideApproval(m.id, stepId, decision)
                      : undefined}
                  />
                );
              })}
            </div>
          )}
          {awayFromBottom && messages.length > 0 && !loadingHistory && (
            // Sticky at the bottom of the scroll area, above the composer.
            <div className="sticky bottom-4 h-0 flex items-start justify-center pointer-events-none">
              <button
                type="button"
                onClick={jumpToLatest}
                className="pointer-events-auto -translate-y-full flex items-center gap-1.5 rounded-full border border-ink-500 bg-ink-800/95 px-3 py-1.5 text-xs text-paper-200 shadow-card hover:border-brass-400/60 hover:text-paper-100 transition-colors"
              >
                {messages.some((m) => m.isStreaming) && (
                  <span className="h-1.5 w-1.5 rounded-full bg-brass-300 animate-pulse" aria-hidden />
                )}
                <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                {messages.some((m) => m.isStreaming) ? "Answer in progress" : "Jump to latest"}
              </button>
            </div>
          )}
        </div>

        <div className="border-t border-ink-600 bg-ink-900 px-3 sm:px-6 pt-3 sm:pt-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4">
          {(readyDocs.length >= 2 || activeDeepMode !== "off") && (
            <div className="max-w-[720px] mx-auto mb-2 flex items-center gap-2 flex-wrap">
              <DocumentScopePicker documents={readyDocs} selected={activeScope} onChange={setScope} />
              <DeepModeChip />
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("Files") || isBusy) return;
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
            }}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              setDragging(false);
              if (!isBusy) attach(Array.from(e.dataTransfer.files));
            }}
            className={cn(
              "relative max-w-[720px] mx-auto flex flex-col rounded-2xl border bg-ink-800 px-3 pt-2.5 pb-2 shadow-card focus-within:border-brass-400/60 transition-colors",
              dragging ? "border-brass-400 border-dashed" : "border-ink-600"
            )}
          >
            {dragging && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-ink-850/90 text-sm text-brass-300">
                Drop files to attach them to your question
              </div>
            )}
            {(image || files.length > 0) && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                {image && <PendingImageChip image={image} onRemove={() => setImage(null)} />}
                {files.map((item) => (
                  <PendingFileChip
                    key={item.id}
                    item={item}
                    onRemove={() => setFiles((prev) => prev.filter((f) => f.id !== item.id))}
                    onAddToShelf={() => addAttachmentToShelf(item.id)}
                  />
                ))}
              </div>
            )}
            {imageError && <p className="mb-1 text-xs text-rust-400">{imageError}</p>}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ATTACH_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (picked.length) attach(picked);
              }}
            />
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData.files);
                if (!pasted.length) return;
                e.preventDefault();
                attach(pasted);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(input);
                }
              }}
              rows={1}
              placeholder={
                readyDocs.length === 0
                  ? "Upload a document to start asking questions..."
                  : activeDeepMode === "research"
                    ? "What should the agent research?"
                    : mode === "agent"
                      ? "Ask the agent to do something..."
                      : "Ask about your documents..."
              }
              className="w-full resize-none bg-transparent text-base sm:text-[15px] text-paper-200 placeholder:text-paper-400 outline-none px-1 py-1 max-h-48 overflow-y-auto"
            />
            <div className="flex items-center gap-1.5 mt-1.5">
              <ComposerToolsButton disabled={isBusy} onAttach={() => fileInputRef.current?.click()} />
              <div className="flex-1" />
              <ModelSwitch disabled={isBusy} />
              <VoiceInputButton value={input} onChange={setInput} disabled={isBusy} />
              {isBusy ? (
                <button
                  type="button"
                  onClick={stop}
                  className="flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-full bg-rust-500 text-ink-950 hover:bg-rust-400 transition-colors shrink-0"
                  aria-label="Stop"
                  title="Stop generating"
                >
                  <Square size={12} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim() || filesReading}
                  title={filesReading ? "Waiting for the attached files to be read" : undefined}
                  className="flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-full bg-brass-400 text-ink-950 disabled:opacity-30 disabled:cursor-not-allowed hover:bg-brass-300 transition-colors shrink-0"
                  aria-label="Send"
                >
                  <ArrowUp size={16} strokeWidth={2.5} />
                </button>
              )}
            </div>
          </form>
          <div className="max-w-[720px] mx-auto mt-2 flex items-center gap-3">
            <ContextGauge context={context} busy={isBusy} onCompact={compactNow} />
            <p className="flex-1 text-center text-[11px] text-paper-400 leading-relaxed">
              <span className="sm:hidden">AI can make mistakes. Check important info.</span>
              <span className="hidden sm:inline">
                AI-generated: it can make mistakes, so check anything important.
                {mode === "rag" && " This is a RAG assistant, not an autonomous agent."}
              </span>
            </p>
            {/* Balances the gauge, so the note stays centered under the input. */}
            <div className="w-14 shrink-0 hidden sm:block" aria-hidden />
          </div>
        </div>
      </div>

      {activeMessage?.sources && activeMessage.sources.length > 0 && (
        <DocumentPanel
          sources={activeMessage.sources}
          rerankMethod={activeMessage.rerankMethod}
          activeIndex={activeCitation?.index ?? null}
          onSelect={(index) => setActiveCitation((c) => (c ? { ...c, index } : c))}
          onClose={() => setActiveCitation(null)}
        />
      )}
    </div>
  );
}

function EmptyState({
  hasDocuments,
  mode,
  onPick,
  onAskExtract,
}: {
  hasDocuments: boolean;
  mode: "rag" | "agent";
  onPick: (text: string) => void;
  onAskExtract: (question: string, documentId: string | null) => void;
}) {
  return (
    <div className="min-h-full flex flex-col items-center justify-center px-4 sm:px-6 py-8 sm:py-10 text-center">
      <div className="flex items-center justify-center h-12 w-12 rounded-full border border-brass-400/40 mb-5">
        <BookOpen size={20} className="text-brass-300" />
      </div>
      <h2 className="font-serif italic text-2xl sm:text-3xl text-paper-100">
        {mode === "agent" ? "Ask the agent anything" : "Ask your documents anything"}
      </h2>
      <p className="text-paper-400 mt-3 max-w-md leading-relaxed">
        {mode === "agent"
          ? "It can search your documents, use its other tools, and show you exactly how it got to an answer."
          : hasDocuments
            ? "Every answer is grounded in what you've uploaded, with numbered sources you can open and check."
            : "Add a document on the shelf, then come back here to ask about it."}
      </p>
      {hasDocuments && (
        <div className="mt-6 flex flex-col gap-2 w-full max-w-sm">
          {EXAMPLE_PROMPTS.map((p) => (
            <button
              key={p}
              onClick={() => onPick(p)}
              className="text-left text-sm text-paper-300 border border-ink-600 rounded-lg px-4 py-2.5 hover:border-brass-400/50 hover:bg-ink-800 transition-colors"
            >
              {p}
            </button>
          ))}
        </div>
      )}
      {hasDocuments && <DailyExtractCard onAsk={onAskExtract} />}
      {hasDocuments && <ReviewCards />}
    </div>
  );
}
