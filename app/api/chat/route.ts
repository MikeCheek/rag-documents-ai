import { markActivity } from "@/lib/activity";
import { cloudLimitMessage, describeImage, parseChatImage, withAttachment } from "@/lib/rag/vision";
import { getTimeZone } from "@/lib/daily/extract";
import { NextRequest } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { getDb, chatsTable, chatMessagesTable, documentsTable } from "@/db";
import { getLlmClient } from "@/lib/rag/clients";
import { attachmentBudgetChars, fitFiles, linkAttachments, loadChatFiles, withFiles } from "@/lib/rag/attachments";
import { getActiveTraceId, propagateAttributes, startActiveObservation } from "@langfuse/tracing";
import { ROOT_CONTEXT, context as otelContext } from "@opentelemetry/api";
import { traceUrl, tracingConfigured } from "@/lib/tracing";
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
import { isUuid } from "@/lib/utils";
import { describeError } from "@/lib/db-errors";
import {
  citablePassages,
  citablePassagesWithoutNeighbors,
  ragSystemPrompt,
  ragUserMessage,
} from "@/lib/rag/answer-prompt";
import { checkCitations, type CitationCheck } from "@/lib/rag/citation-check";
import type { Source } from "@/types";
import { readJson } from "@/lib/http/read-json";
import { validTimeZone } from "@/lib/agent/today";
import { parseApprovalAnswer, recordApproval } from "@/lib/agent/approvals";
import { newTally, settledWh, withActivity } from "@/lib/energy/context";
import { getEnergyAssumptions } from "@/lib/energy/assumptions";
import { co2Grams } from "@/lib/energy/record";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;



export async function POST(req: NextRequest) {
  markActivity();
  // Parsed before the event stream starts, so a bad body is a plain 400.
  const body = await readJson(req);
  if (body instanceof Response) return body;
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

  // Tagged for the energy profile: everything this turn runs counts as it,
  // and the tally adds up its energy for the figure under the answer.
  const tally = newTally();
  const turnEnergy = async (): Promise<{ wh: number; co2g: number } | null> => {
    if (process.env.ENERGY_PROFILE === "0") return null;
    try {
      const wh = await settledWh(tally);
      return { wh, co2g: co2Grams(wh, await getEnergyAssumptions()) };
    } catch {
      return null;
    }
  };
  withActivity(body?.mode === "agent" ? "agent" : "chat", async () => {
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

      // Other attached files were stored when attached (app/api/attachments);
      // they're cut to fit the model's window: a long one sends its start
      // and the passages that matter for this question.
      const loadedFiles = await loadChatFiles(body?.files, chatId ?? null);
      if (typeof loadedFiles === "string") {
        send({ type: "error", message: loadedFiles });
        close();
        return;
      }
      if (loadedFiles.some((f) => f.text.length > 4_000)) send({ type: "stage", stage: "reading_files" });
      const files = await fitFiles(
        loadedFiles,
        attachmentBudgetChars((await contextLimitsFor(await getSettings())).windowTokens),
        query
      );

      // An attached image is described first, with the question in mind,
      // and travels as text from there (lib/rag/vision.ts): every answering
      // model can use it, local ones included.
      const image = parseChatImage(body?.image);
      if (typeof image === "string") {
        send({ type: "error", message: image });
        close();
        return;
      }
      let attachment: { name: string; description: string } | null = null;
      if (image) {
        send({ type: "stage", stage: "describing", detail: image.name });
        let description: string;
        try {
          const tz = await getTimeZone();
          const described = await describeImage(
            image.data,
            image.mimeType,
            { kind: "question", question: query },
            await getSettings(),
            req.signal,
            {
              // Cloud limit reached: say so, and that this takes minutes.
              onLocal: (cloud) =>
                send({
                  type: "stage",
                  stage: "describing",
                  detail: `${cloudLimitMessage(cloud, tz)} Using the slow local model, about 3 minutes`,
                }),
            }
          );
          description = described.text;
        } catch (err: any) {
          if (req.signal.aborted) throw err;
          const status = Number(err?.status);
          send({
            type: "error",
            message:
              status === 503 && err?.cloud
                ? `${err.message} No local vision model is available either (Local AI Lab), so the image couldn't be read.`
                : status === 429 || status >= 500
                ? "The free vision models are all busy right now, so the image couldn't be read. Try again in a minute, or pick another vision model in Method > General."
                : `The image couldn't be read: ${err?.message ?? err}`,
          });
          close();
          return;
        }
        attachment = { name: image.name, description };
      }
      // What the models get; the chat shows and stores the question alone.
      const question = withFiles(withAttachment(query, attachment), files);
      const searchQuery = attachment ? `${query} ${attachment.description.slice(0, 400)}` : query;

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
      if (conversationTokens(summary, history, question) > limits.budgetTokens) {
        send({ type: "stage", stage: "compacting", detail: "the conversation is close to the model's context limit" });
        try {
          const result = await timing.time("compaction", () =>
            compactChat(activeChatId, { pending: question, abortSignal: req.signal })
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

      // An answer to an approval card on the latest reply (Agent mode):
      // recorded before the new turn, and an approved call is made first.
      const approvalAnswer = mode === "agent" && chatId ? parseApprovalAnswer(body?.approval) : null;
      let approvedCall: { name: string; arguments: Record<string, unknown> } | undefined;
      if (approvalAnswer) {
        const recorded = await recordApproval(activeChatId, approvalAnswer);
        if ("error" in recorded) {
          send({ type: "error", message: recorded.error });
          close();
          return;
        }
        approvedCall = recorded.call;
      }

      await db.insert(chatMessagesTable).values({
        chatId: activeChatId,
        role: "user",
        content: query,
        mode,
        editGroupId,
        documentScope,
        attachment,
        files: files.length ? files : null,
      });
      await linkAttachments(files, activeChatId);
      awaitingReply = true;

      // ---------------------------------------------------------------
      // Agent mode: the model can call tools (possibly several times) in
      // a loop before producing a final answer. See lib/agent/loop.ts.
      // ---------------------------------------------------------------
      if (mode === "agent") {
        // Mutually exclusive; research wins if a client sends both.
        const deepResearch = body?.deepResearch === true;
        const deepThinking = body?.deepThinking === true && !deepResearch;
        // One Langfuse trace per turn, grouped by chat (lib/tracing.ts). A
        // no-op when tracing is off.
        // The turn runs inside one span, so its trace id is known for the
        // "Trace" link on the answer.
        let turnTraceUrl: string | null = null;
        // Started from the root context: Next.js wraps the request in a span
        // of its own that isn't exported, and a trace whose root is missing
        // shows as "not found" in Langfuse.
        const traced = <T,>(name: string, run: () => Promise<T>): Promise<T> =>
          tracingConfigured()
            ? otelContext.with(ROOT_CONTEXT, () => startActiveObservation(name, async () => {
              turnTraceUrl = traceUrl(getActiveTraceId() ?? "");
              return run();
            }))
            : run();
        const traceAttributes = {
          traceName: deepResearch ? "agent: deep research" : deepThinking ? "agent: deep thinking" : "agent",
          sessionId: activeChatId,
          tags: [settings.localLlm ? "local" : "openrouter", settings.localLlm?.model ?? settings.openrouterModel],
        };
        const { finalContent, steps, sources, webSources: foundWebSources, rerankMethod, llmCallCount: agentCalls, promptTokens, thinking, route } =
          await traced(traceAttributes.traceName, () => propagateAttributes(traceAttributes, () => runAgentLoop(
          question,
          history,
          summary,
          activeChatId,
          settings,
          {
            onStage: (stage, detail) => send({ type: "stage", stage, detail }),
            onStep: (step, index) => send({ type: "agent_step", step, ...(index !== undefined && { index }) }),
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
          { documentIds, abortSignal: req.signal, deepThinking, deepResearch, attachmentQuestion: attachment || files.length ? query : undefined,
            timeZone: validTimeZone(body?.timeZone), approvedCall }
        )));
        // Set inside the span's callback, which TypeScript can't follow.
        const traceLink = turnTraceUrl as string | null;
        if (traceLink) send({ type: "trace", url: traceLink });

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
            agentOptions: { deepThinking, deepResearch, thinking, ...(route && { route }), ...(traceLink && { traceUrl: traceLink }) },
            energy: await turnEnergy(),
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
        send({
          type: "done",
          messageId: assistantMessage.id,
          followUps: settings.followUps && !!finalContent && !wasStopped,
          energy: assistantMessage.energy ?? null,
        });
        return;
      }

      // ---------------------------------------------------------------
      // RAG mode: fixed retrieve-then-answer pipeline.
      // ---------------------------------------------------------------
      const retrieval = await runRetrievalPipeline(
        searchQuery,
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
              query: question,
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
        const systemPrompt = ragSystemPrompt({ overview, verdictNote, summary });
        // What's left of the window for passages once everything else in
        // the request, and room for the answer, is counted. Matters on
        // small local windows (8K), where all the retrieved passages with
        // their neighbors may not fit.
        const passageBudget =
          limits.windowTokens -
          answerReserveTokens(limits.windowTokens) -
          estimateTokens(systemPrompt) -
          conversationTokens(null, history, `Question: ${question}`) -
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
                    content: ragUserMessage(context, question),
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
          energy: await turnEnergy(),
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
      send({
        type: "done",
        messageId: assistantMessage.id,
        followUps: settings.followUps && !!answer && !req.signal.aborted,
        energy: assistantMessage.energy ?? null,
      });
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
  });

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

/** Web sources as the browser and the database keep them: no page text. */
function slimWebSources(webSources: WebSource[]): WebSource[] {
  return webSources.map(({ content: _content, ...rest }) => rest);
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
