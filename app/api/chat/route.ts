import { NextRequest } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { getDb, chatsTable, chatMessagesTable, documentsTable } from "@/db";
import { getLlmClient } from "@/lib/rag/clients";
import { runRetrievalPipeline } from "@/lib/rag/pipeline";
import { runAgentLoop } from "@/lib/agent/loop";
import { getSettings } from "@/lib/rag/settings";
import { createEventStream } from "@/lib/stream";
import { incrementChunkUsage, logApiCall } from "@/lib/rag/usage";
import { deriveTitle, getContextUsage, loadChatContext } from "@/lib/rag/chats";
import { compactChat } from "@/lib/rag/compaction";
import {
  answerReserveTokens,
  contextLimitsFor,
  conversationTokens,
  estimateTokens,
  fitPassages,
} from "@/lib/rag/context-budget";
import { learnContextWindowFromError } from "@/lib/rag/local-context";
import { detectPdfs } from "@/lib/web/pdf-link";
import { createThinkFilter } from "@/lib/rag/think";
import { checkAndCorrect, verdictInstruction } from "@/lib/rag/sufficiency";
import { isOverviewQuestion, shelfOverview } from "@/lib/rag/shelf-lookup";
import { TimingCollector, persistTimings } from "@/lib/rag/timing";
import { openrouterLimiter } from "@/lib/rag/rate-limiter";
import type { AppSettings, ChatMode, WebSource } from "@/types";
import { formatPages, isUuid } from "@/lib/utils";
import { RICH_FORMATTING_GUIDE } from "@/lib/rich/prompt";
import { describeError } from "@/lib/db-errors";
import { expandWithNeighbors } from "@/lib/rag/context";
import { checkCitations, type CitationCheck } from "@/lib/rag/citation-check";
import type { Source } from "@/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const SYSTEM_PROMPT_BASE = `You are a careful research assistant that answers questions using only the excerpts provided in <context>. Each excerpt is labeled with a source number like [1], [2], etc.

Rules:
1. Answer using only information found in the context. Do not use outside knowledge.
2. Cite every factual claim with the matching source number in square brackets, e.g. "The mitochondria produces ATP [2]." Cite inline, right after the claim.
3. If multiple sources support a claim, cite all of them, e.g. [1][3].
4. If the context does not contain enough information to answer, say so plainly and explain what's missing. Do not guess or invent facts.
5. Write in clear, well-organized prose (short paragraphs or a list when helpful). Do not repeat the question back.
6. For math, chemistry, or nuclear notation, write LaTeX delimited with single dollar signs for inline (e.g. $E=mc^2$) and double dollar signs for standalone equations (e.g. $$...$$). Do not use \\( \\) or \\[ \\] delimiters.

${RICH_FORMATTING_GUIDE}`;

export async function POST(req: NextRequest) {
  const { stream, send, close } = createEventStream();

  // How full the chat's context is now, for the gauge under the prompt
  // bar. Best-effort: never fails the turn it's reporting on.
  async function sendContext(chatId: string, settings: AppSettings) {
    try {
      send({ type: "context", context: await getContextUsage(chatId, settings) });
    } catch (err) {
      console.error("Couldn't measure chat context:", err);
    }
  }

  (async () => {
    let chatId: string | undefined;
    // Tracked outside the try so a failure partway through a turn can still
    // be saved: without this, a failed turn left a question with no reply
    // in the chat's history, and any answer streamed so far was lost.
    let awaitingReply = false;
    let partialAnswer = "";
    let turnMode: ChatMode = "rag";
    let turnEditGroupId: string | undefined;
    // For the error handler: a local server refusing an over-long request.
    let turnLocalLlm: AppSettings["localLlm"] = null;
    try {
      const body = await req.json();
      const query: string = (body?.query ?? "").trim();
      chatId = typeof body?.chatId === "string" ? body.chatId : undefined;
      const mode: ChatMode = body?.mode === "agent" ? "agent" : "rag";
      turnMode = mode;
      // Optional: restrict this question to specific documents (by id).
      const documentIds: string[] | undefined = Array.isArray(body?.documentIds)
        ? body.documentIds.filter(isUuid)
        : undefined;
      // Present only when this turn is replacing an edited message —
      // tags both the new user message and its reply so they join the
      // same version group as whatever was just deactivated by
      // /api/chats/[id]/messages/start-edit, instead of starting a new,
      // unrelated group.
      const editGroupId: string | undefined =
        typeof body?.editGroupId === "string" ? body.editGroupId : undefined;
      turnEditGroupId = editGroupId;

      if (!query) {
        send({ type: "error", message: "Empty question." });
        close();
        return;
      }

      const db = getDb();

      // Saved on the question (with names, so it still reads correctly if a
      // document is renamed or deleted later) and shown with it in the chat.
      const documentScope = documentIds?.length
        ? await db
            .select({ id: documentsTable.id, name: documentsTable.name })
            .from(documentsTable)
            .where(inArray(documentsTable.id, documentIds))
        : null;

      if (!chatId) {
        const [chat] = await db
          .insert(chatsTable)
          .values({ title: deriveTitle(query) })
          .returning();
        chatId = chat.id;
        send({
          type: "chat",
          chat: {
            id: chat.id,
            title: chat.title,
            pinned: chat.pinned,
            createdAt: chat.createdAt,
            updatedAt: chat.updatedAt,
          },
        });
      }

      const activeChatId: string = chatId;
      let { history, summary } = await loadChatContext(activeChatId);
      const settings = await getSettings();
      turnLocalLlm = settings.localLlm;
      const turnStartedAt = Date.now();
      const timing = new TimingCollector();

      // The whole conversation since the last summary is sent with the
      // question. If that wouldn't fit the model's context budget, fold
      // older messages into the summary first (lib/rag/compaction.ts).
      let compactionCalls = 0;
      const limits = await contextLimitsFor(settings);
      if (conversationTokens(summary, history, query) > limits.budgetTokens) {
        send({ type: "stage", stage: "compacting", detail: "the conversation is close to the model's context limit" });
        try {
          const result = await timing.time("compaction", () =>
            compactChat(activeChatId, { pending: query, abortSignal: req.signal })
          );
          compactionCalls = result.llmCalls;
          if (result.compacted) ({ history, summary } = await loadChatContext(activeChatId));
        } catch (err) {
          if (req.signal.aborted) throw err;
          // Not fatal: the reserve left for passages and the answer usually
          // still has room, and the next turn tries again.
          console.error("Chat compaction failed:", err);
        }
      }

      await db.insert(chatMessagesTable).values({
        chatId: activeChatId,
        role: "user",
        content: query,
        mode,
        editGroupId,
        documentScope,
      });
      awaitingReply = true;

      // ---------------------------------------------------------------
      // Agent mode: the model can call tools (possibly several times) in
      // a loop before producing a final answer. See lib/agent/loop.ts.
      // ---------------------------------------------------------------
      if (mode === "agent") {
        // Mutually exclusive; research wins if a client sends both.
        const deepResearch = body?.deepResearch === true;
        const deepThinking = body?.deepThinking === true && !deepResearch;
        const { finalContent, steps, sources, webSources: foundWebSources, rerankMethod, llmCallCount: agentCalls, promptTokens, thinking } =
          await runAgentLoop(
          query,
          history,
          summary,
          activeChatId,
          settings,
          {
            onStage: (stage, detail) => send({ type: "stage", stage, detail }),
            onStep: (step) => send({ type: "agent_step", step }),
            onToken: (content) => {
              partialAnswer += content;
              send({ type: "token", content });
            },
            onTokenReset: () => {
              partialAnswer = "";
              send({ type: "token_reset" });
            },
            onSources: (sources, rerankMethod) => send({ type: "sources", sources, rerankMethod }),
            onWebSources: (webSources) => send({ type: "web_sources", webSources: slimWebSources(webSources) }),
            onReasoning: (text) => send({ type: "reasoning", text }),
          },
          timing,
          { documentIds, abortSignal: req.signal, deepThinking, deepResearch }
        );

        const llmCallCount = agentCalls + compactionCalls;
        const durationMs = Date.now() - turnStartedAt;

        // Which results have a PDF behind them, for the "PDF" tag and so
        // "Add to shelf" adds the PDF. Pages the agent read already know;
        // the rest are checked now, in parallel, after the answer streamed.
        let webSources = foundWebSources;
        if (webSources.length && !req.signal.aborted) {
          send({ type: "stage", stage: "checking_pdfs" });
          webSources = await detectPdfs(webSources).catch(() => webSources);
          send({ type: "web_sources", webSources: slimWebSources(webSources) });
        }
        timing.record("total", durationMs);

        const wasStopped = req.signal.aborted;
        const agentCitationCheck =
          finalContent && !wasStopped && sources.length
            ? runCitationCheck(finalContent, await citablePassages(sources))
            : null;
        if (agentCitationCheck) send({ type: "citation_check", citationCheck: agentCitationCheck });
        const persistedContent =
          finalContent || (wasStopped ? "_(Stopped before an answer was generated.)_" : "");

        const [assistantMessage] = await db
          .insert(chatMessagesTable)
          .values({
            chatId: activeChatId,
            role: "assistant",
            content: persistedContent,
            mode: "agent",
            citationCheck: agentCitationCheck,
            agentSteps: steps.length ? steps : null,
            sources: sources.length ? sources : null,
            rerankMethod: sources.length ? rerankMethod : null,
            webSources: webSources.length ? slimWebSources(webSources) : null,
            apiCallCount: llmCallCount,
            durationMs,
            promptTokens,
            editGroupId,
            agentOptions: { deepThinking, deepResearch, thinking },
          })
          .returning();
        awaitingReply = false;
        await db
          .update(chatsTable)
          .set({ updatedAt: new Date() })
          .where(eq(chatsTable.id, activeChatId));

        persistTimings(activeChatId, assistantMessage.id, "agent", timing.getAll());

        send({ type: "usage", apiCallCount: llmCallCount, durationMs });
        await sendContext(activeChatId, settings);
        send({ type: "done" });
        return;
      }

      // ---------------------------------------------------------------
      // RAG mode: fixed retrieve-then-answer pipeline.
      // ---------------------------------------------------------------
      const retrieval = await runRetrievalPipeline(
        query,
        history,
        summary,
        settings,
        (stage, detail) => send({ type: "stage", stage, detail }),
        timing,
        { documentIds, abortSignal: req.signal }
      );

      // A question about the documents as a whole ("what do my documents
      // cover?") is answered from each document's summary, which passage
      // retrieval can't give: it returns whatever ranks highest.
      const overviewQuestion = isOverviewQuestion(query);
      const overview = overviewQuestion
        ? await shelfOverview(documentIds, Math.min(12_000, Math.floor(limits.windowTokens * 3.5 * 0.3)))
        : null;

      // Do the passages answer the question? Scores first, the model only
      // when they're borderline, and one reworded search if they don't
      // (lib/rag/sufficiency.ts). Not for overview questions, which the
      // summaries answer.
      const checked = overview
        ? { check: null, sources: retrieval.sources, rerankMethod: retrieval.rerankMethod, llmCalls: 0 }
        : await timing.time("retrieval_check", () =>
            checkAndCorrect({
              query,
              sources: retrieval.sources,
              rerankMethod: retrieval.rerankMethod,
              settings,
              documentIds,
              gradeMaxChars: Math.min(12_000, Math.floor((limits.windowTokens - 1_500) * 3.5 * 0.6)),
              onStage: (stage, detail) => send({ type: "stage", stage, detail }),
              abortSignal: req.signal,
            })
          );
      const { sources, rerankMethod, check: retrievalCheck } = checked;
      if (retrievalCheck) send({ type: "retrieval_check", retrievalCheck });

      send({ type: "sources", sources, rerankMethod });
      incrementChunkUsage(sources.map((s) => s.chunkId));

      let answer = "";
      let expandedPassages: string[] = [];
      // Deterministic from settings: the pipeline makes exactly one
      // optimize_query call when that mode is "llm", and the final answer
      // call only happens when there are sources to answer from.
      let llmCallCount = compactionCalls + (settings.queryOptimization === "llm" ? 1 : 0) + checked.llmCalls;
      let promptTokens: number | null = null;

      if (sources.length === 0 && !overview) {
        answer =
          "I couldn't find anything relevant in the uploaded documents to answer that. Try uploading a document on this topic, or rephrase your question.";
        send({ type: "token", content: answer });
      } else {
        llmCallCount++;
        // Each source carries its neighboring passages, for context the
        // chunk boundary would otherwise cut off (lib/rag/context.ts).
        const verdictNote = retrievalCheck ? verdictInstruction(retrievalCheck) : null;
        const systemPrompt = [
          SYSTEM_PROMPT_BASE,
          overview
            ? `The question is about the documents as a whole. Answer it from this overview of every document (their summaries), and cite passages [n] only where you use them.\n\n${overview}`
            : null,
          verdictNote,
          summary ? `Earlier conversation summary, for context:\n${summary}` : null,
        ]
          .filter(Boolean)
          .join("\n\n");
        // What's left of the window for passages once everything else in
        // the request, and room for the answer, is counted. Matters on
        // small local windows (8K), where all the retrieved passages with
        // their neighbors may not fit.
        const passageBudget =
          limits.windowTokens -
          answerReserveTokens(limits.windowTokens) -
          estimateTokens(systemPrompt) -
          conversationTokens(null, history, `Question: ${query}`) -
          32;
        expandedPassages = fitPassages(
          await citablePassages(sources),
          citablePassagesWithoutNeighbors(sources),
          passageBudget
        );
        const context = expandedPassages.join("\n\n---\n\n");

        const waitStartedAt = Date.now();
        if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap, (waitMs) =>
          send({
            type: "stage",
            stage: "rate_limited",
            detail: `waiting ${Math.ceil(waitMs / 1000)}s for OpenRouter's rate limit`,
          })
        );
        const actuallyWaitedMs = Date.now() - waitStartedAt;
        if (actuallyWaitedMs > 50) timing.record("rate_limit_wait", actuallyWaitedMs);

        await timing.time("generate", async () => {
          const llm = getLlmClient(settings);
          let totalTokens: number | undefined;

          try {
            const completion = await llm.chat.completions.create(
              {
                model: settings.localLlm?.model ?? settings.openrouterModel,
                stream: true,
                ...(!settings.localLlm && { stream_options: { include_usage: true } }),
                temperature: 0.3,
                messages: [
                  { role: "system", content: systemPrompt },
                  ...history.map((m) => ({ role: m.role, content: m.content })),
                  {
                    role: "user",
                    content: `<context>\n${context}\n</context>\n\nQuestion: ${query}`,
                  },
                ],
              },
              { signal: req.signal }
            );

            // A local reasoning model may put its thinking in <think> tags
            // in the text: kept out of the answer (lib/rag/think.ts).
            const think = createThinkFilter();
            const emit = (visible: string) => {
              if (!visible) return;
              answer += visible;
              partialAnswer = answer;
              send({ type: "token", content: visible });
            };
            for await (const chunk of completion) {
              const delta = chunk.choices[0]?.delta?.content;
              if (delta) emit(think.push(delta));
              if (chunk.usage?.total_tokens) totalTokens = chunk.usage.total_tokens;
              if (chunk.usage?.prompt_tokens) promptTokens = chunk.usage.prompt_tokens;
            }
            emit(think.flush());
          } catch (err: any) {
            // A genuine failure (before or during the stream) should still
            // surface normally — only a deliberate stop (our own signal
            // firing) is handled here, keeping whatever text streamed in
            // before it rather than throwing the partial answer away.
            if (!req.signal.aborted) throw err;
          }

          logApiCall(settings.localLlm ? "local" : "openrouter", "chat_completion", { tokensUsed: totalTokens });
        });
      }

      const durationMs = Date.now() - turnStartedAt;
      timing.record("total", durationMs);

      const persistedAnswer =
        answer || (req.signal.aborted ? "_(Stopped before an answer was generated.)_" : "");

      const citationCheck =
        answer && sources.length && !req.signal.aborted ? runCitationCheck(answer, expandedPassages) : null;
      if (citationCheck) send({ type: "citation_check", citationCheck });

      const [assistantMessage] = await db
        .insert(chatMessagesTable)
        .values({
          chatId: activeChatId,
          role: "assistant",
          content: persistedAnswer,
          mode: "rag",
          retrievalCheck,
          citationCheck,
          sources: sources.length ? sources : null,
          rerankMethod,
          apiCallCount: llmCallCount,
          durationMs,
          promptTokens,
          editGroupId,
        })
        .returning();
      awaitingReply = false;
      await db
        .update(chatsTable)
        .set({ updatedAt: new Date() })
        .where(eq(chatsTable.id, activeChatId));

      persistTimings(activeChatId, assistantMessage.id, "rag", timing.getAll());

      send({ type: "usage", apiCallCount: llmCallCount, durationMs });
      await sendContext(activeChatId, settings);
      send({ type: "done" });
    } catch (err: any) {
      const stopped = req.signal.aborted;
      // A stop that lands before either branch's own graceful-abort
      // handling (e.g. during retrieval) isn't a failure: no error log, and
      // no error event, since nobody's listening anymore.
      if (!stopped) console.error("Chat route failed:", err);
      const learnedWindow = learnContextWindowFromError(turnLocalLlm, err);
      const message = learnedWindow
        ? `This request was too long for your local model's ${learnedWindow.toLocaleString()}-token context. ` +
          `The Reading Room now knows that limit: send your message again and older messages will be compacted to fit. ` +
          `For longer chats, raise the context size in Local AI Lab (or your model server).`
        : describeError(err);
      if (!stopped) send({ type: "error", message });
      // Either way the question gets a reply in the history, rather than
      // being left unanswered: what was produced so far, plus why it ended.
      if (awaitingReply && chatId) {
        await saveFailedTurn(chatId, turnMode, partialAnswer, stopped ? null : message, turnEditGroupId);
      }
    } finally {
      close();
    }
  })();

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

/** Saves whatever was produced before a turn failed or was stopped, plus
 *  why it ended, so reopening the chat shows that instead of an unanswered
 *  question. `error` is null for a deliberate stop. */
async function saveFailedTurn(
  chatId: string,
  mode: ChatMode,
  partial: string,
  error: string | null,
  editGroupId: string | undefined
) {
  try {
    const note = error ? `_This answer was interrupted: ${error}_` : "_(Stopped before an answer was generated.)_";
    const content = !partial.trim() ? note : error ? `${partial}\n\n${note}` : partial;
    const db = getDb();
    await db.insert(chatMessagesTable).values({ chatId, role: "assistant", content, mode, editGroupId });
    await db.update(chatsTable).set({ updatedAt: new Date() }).where(eq(chatsTable.id, chatId));
  } catch (saveErr) {
    console.error("Failed to save interrupted turn:", saveErr);
  }
}

/**
 * Sources as the model sees them: a label (document, page) plus the
 * passage with its neighbors stitched on. Used both to build the RAG
 * prompt and to check the answer's citations against the same text.
 */
/** Web sources as the browser and the database keep them: no page text. */
function slimWebSources(webSources: WebSource[]): WebSource[] {
  return webSources.map(({ content: _content, ...rest }) => rest);
}

function citablePassagesWithoutNeighbors(sources: Source[]): string[] {
  return sources.map((s, i) => {
    const pages = formatPages(s.pageStart, s.pageEnd);
    return `[${i + 1}] (from "${s.documentName}"${pages ? `, ${pages}` : ""})\n${s.content}`;
  });
}

async function citablePassages(sources: Source[]): Promise<string[]> {
  const expanded = await expandWithNeighbors(sources);
  return sources.map((s, i) => {
    const pages = formatPages(s.pageStart, s.pageEnd);
    return `[${i + 1}] (from "${s.documentName}"${pages ? `, ${pages}` : ""})\n${expanded.get(s.chunkId) ?? s.content}`;
  });
}

/** Never lets a checking bug break an answer that was already produced. */
function runCitationCheck(answer: string, passages: string[]): CitationCheck | null {
  try {
    return checkCitations(answer, passages);
  } catch (err) {
    console.error("Citation check failed:", err);
    return null;
  }
}
