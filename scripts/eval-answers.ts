// Measures answers, not just retrieval: for each question in
// eval/questions.json, RAG mode's real pipeline (retrieval, the retrieval
// check, the same prompt) writes an answer, a judge model grades it
// against the passage the question came from, and the citation checker
// counts unsupported statements. Unanswerable questions should be declined.
//
//   npm run eval:answers                         # your configured model answers and judges
//   npm run eval:answers -- --answer-model google/gemma-4-31b-it:free --judge-model google/gemma-4-31b-it:free
//   npm run eval:answers -- --limit 10 --no-cohere --label local-llama
//
// Answering and grading can run apart (free models allow 50 requests a
// day without credits): --no-judge writes the answers only, and
// --judge-only eval/results/answers-<label>.json grades the ones not yet
// graded. Results are saved after every question, and a stopped run
// resumes where it was unless --fresh is given.
//
// --answer-model / --judge-model name an OpenRouter model (sends the
// question and passages to OpenRouter). A model judging its own answers is
// lenient: use a stronger judge where you can. Results are saved to
// eval/results/answers-<label>.json.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { config } from "dotenv";

config({ path: ".env.local" });
config();

const value = (args: string[], name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries rate limits and brief outages (free models allow few calls a minute). */
async function withRetry<T>(fn: () => Promise<T>, what: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const status = err?.status ?? err?.response?.status;
      if (attempt >= 6 || ![408, 429, 500, 502, 503, 504].includes(status)) throw err;
      const wait = Math.min(90_000, 10_000 * attempt);
      process.stdout.write(`\n  ${what}: ${status}, retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const file = value(args, "file") ?? "eval/questions.json";
  const limit = Number(value(args, "limit") ?? Infinity);
  const answerModel = value(args, "answer-model");
  const judgeModel = value(args, "judge-model");

  const { eq, and, ilike } = await import("drizzle-orm");
  const { getDb, chunksTable, documentsTable } = await import("@/db");
  const { validateCases } = await import("@/lib/eval/score");
  const judge = await import("@/lib/eval/judge");
  const { runRetrievalPipeline } = await import("@/lib/rag/pipeline");
  const { checkAndCorrect, verdictInstruction } = await import("@/lib/rag/sufficiency");
  const { getSettings } = await import("@/lib/rag/settings");
  const { getLlmClient } = await import("@/lib/rag/clients");
  const { TimingCollector } = await import("@/lib/rag/timing");
  const { stripThink } = await import("@/lib/rag/think");
  const { checkCitations } = await import("@/lib/rag/citation-check");
  const { answerReserveTokens, contextLimitsFor, estimateTokens, fitPassages } = await import("@/lib/rag/context-budget");
  const { citablePassages, citablePassagesWithoutNeighbors, ragSystemPrompt, ragUserMessage } = await import(
    "@/lib/rag/answer-prompt"
  );

  const cases = validateCases(JSON.parse(await readFile(file, "utf-8"))).slice(0, limit);
  const base = await getSettings();
  const settings = {
    ...base,
    rerankMethod: base.rerankMethod === "cohere" && args.includes("--no-cohere") ? "bm25" : base.rerankMethod,
  } as typeof base;
  const answerSettings = answerModel ? { ...settings, localLlm: null, openrouterModel: answerModel } : settings;
  const judgeSettings = judgeModel ? { ...settings, localLlm: null, openrouterModel: judgeModel } : settings;
  const modelName = (s: typeof settings) => s.localLlm?.model ?? s.openrouterModel;
  const label = value(args, "label") ?? modelName(answerSettings).replace(/[^\w.-]+/g, "_");
  const limits = await contextLimitsFor(answerSettings);

  console.log(
    `${cases.length} question(s); answers: ${modelName(answerSettings)} (${limits.windowTokens} tokens), judge: ${modelName(judgeSettings)}, rerank: ${settings.rerankMethod}\n`
  );

  const db = getDb();
  /** The passage the question was written from: the case's document, containing its phrase. */
  async function referenceFor(c: { document: string; contains?: string }): Promise<string | null> {
    if (!c.contains) return null;
    const [row] = await db
      .select({ content: chunksTable.content })
      .from(chunksTable)
      .innerJoin(documentsTable, eq(chunksTable.documentId, documentsTable.id))
      .where(and(eq(documentsTable.name, c.document), ilike(chunksTable.content, `%${c.contains.replace(/[%_\\]/g, "\\$&")}%`)))
      .limit(1);
    return row?.content ?? null;
  }

  type Result = import("@/lib/eval/judge").AnswerResult & {
    question: string;
    answer: string;
    reference: string | null;
    reason: string;
  };
  await mkdir("eval/results", { recursive: true });
  const judgeOnly = value(args, "judge-only");
  const out = judgeOnly ?? `eval/results/answers-${label}.json`;
  let results: Result[] = [];
  let meta = { answerModel: modelName(answerSettings), judgeModel: modelName(judgeSettings) };
  const save = () => writeFile(out, JSON.stringify({ ...meta, summary: judge.summarizeAnswers(results), results }, null, 2));

  if (judgeOnly) {
    const saved = JSON.parse(await readFile(judgeOnly, "utf-8"));
    results = saved.results;
    meta = { answerModel: saved.answerModel, judgeModel: modelName(judgeSettings) };
    console.log(`Grading ${results.filter((r) => r.verdict === null).length} ungraded answer(s) from ${judgeOnly}`);
  } else {
    // A run that stopped (model crashed, Ctrl+C) picks up where it was;
    // --fresh starts over.
    if (!args.includes("--fresh")) {
      try {
        const saved = JSON.parse(await readFile(out, "utf-8"));
        if (saved.answerModel === meta.answerModel) results = saved.results;
      } catch {}
      if (results.length) console.log(`Resuming: ${results.length} answer(s) already in ${out}`);
    }
    const done = new Set(results.map((r) => r.question));
    for (const [i, c] of cases.entries()) {
      if (done.has(c.question)) continue;
      process.stdout.write(`\r  answering ${i + 1}/${cases.length}`);
      const started = Date.now();
      const retrieval = await runRetrievalPipeline(c.question, [], null, settings, () => {}, new TimingCollector());
      const checked = await checkAndCorrect({
        query: c.question,
        sources: retrieval.sources,
        rerankMethod: retrieval.rerankMethod,
        settings: answerSettings,
        gradeMaxChars: Math.min(12_000, Math.floor((limits.windowTokens - 1_500) * 3.5 * 0.6)),
        onStage: () => {},
      });
      const sources = checked.sources;

      let answer: string;
      let passages: string[] = [];
      if (sources.length === 0) {
        answer = "I couldn't find anything relevant in the uploaded documents to answer that.";
      } else {
        const verdictNote = checked.check ? verdictInstruction(checked.check) : null;
        const systemPrompt = ragSystemPrompt({ verdictNote });
        const budget =
          limits.windowTokens - answerReserveTokens(limits.windowTokens) - estimateTokens(systemPrompt) - estimateTokens(c.question) - 64;
        passages = fitPassages(await citablePassages(sources as any), citablePassagesWithoutNeighbors(sources as any), budget);
        const response = await withRetry(
          () =>
            getLlmClient(answerSettings).chat.completions.create({
              model: modelName(answerSettings),
              temperature: 0.3,
              max_tokens: answerReserveTokens(limits.windowTokens),
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: ragUserMessage(passages.join("\n\n---\n\n"), c.question) },
              ],
            }),
          "answer"
        );
        answer = stripThink(response.choices[0]?.message?.content ?? "");
      }
      results.push({
        question: c.question,
        unanswerable: !!c.unanswerable,
        verdict: null,
        reason: "",
        citationIssues: passages.length ? checkCitations(answer, passages).issues.length : 0,
        seconds: (Date.now() - started) / 1000,
        answer,
        reference: c.unanswerable ? null : await referenceFor(c),
      });
      await save();
    }
    process.stdout.write("\n");
  }

  if (!args.includes("--no-judge")) {
    const pending = results.filter((r) => r.verdict === null && (r.unanswerable || r.reference));
    for (const [i, r] of pending.entries()) {
      process.stdout.write(`\r  grading ${i + 1}/${pending.length}`);
      try {
        const reply = await withRetry(
          () =>
            getLlmClient(judgeSettings).chat.completions.create({
              model: modelName(judgeSettings),
              temperature: 0,
              max_tokens: 4_000, // room for a reasoning judge to think first
              messages: [
                { role: "system", content: r.unanswerable ? judge.UNANSWERABLE_JUDGE_PROMPT : judge.JUDGE_PROMPT },
                { role: "user", content: judge.judgeRequest(r.question, r.answer, r.reference) },
              ],
            }),
          "judge"
        );
        const graded = judge.parseJudge(reply.choices[0]?.message?.content ?? "");
        r.verdict = graded?.verdict ?? null;
        r.reason = graded?.reason ?? "judge reply unreadable";
        await save();
      } catch (err: any) {
        // Out of quota: what's graded is saved, --judge-only finishes later.
        console.error(`\n  Grading stopped: ${err?.error?.message ?? err?.message ?? err}`);
        console.error(`  Resume with: npm run eval:answers -- --judge-only ${out}${judgeModel ? ` --judge-model ${judgeModel}` : ""}`);
        break;
      }
    }
    process.stdout.write("\n");
  }

  const s = judge.summarizeAnswers(results);
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "n/a");
  const graded = s.correct + s.partial + s.wrong + s.declined;
  console.log(`\n\nAnswerable (${graded} graded of ${s.answerable}):`);
  console.log(`  correct  ${s.correct} (${pct(s.correct, graded)})`);
  console.log(`  partial  ${s.partial} (${pct(s.partial, graded)})`);
  console.log(`  wrong    ${s.wrong} (${pct(s.wrong, graded)})`);
  console.log(`  declined ${s.declined} (${pct(s.declined, graded)})`);
  console.log(`Unanswerable: ${s.unanswerable - s.madeUp}/${s.unanswerable} declined, ${s.madeUp} answered anyway`);
  console.log(`Citation issues per answer: ${s.citationIssuesPerAnswer.toFixed(2)}`);
  console.log(`Time per answer: ${s.secondsPerAnswer.toFixed(1)}s`);
  for (const r of results.filter((r) => r.verdict === "wrong" || (r.unanswerable && r.verdict !== "declined"))) {
    console.log(`  - ${r.verdict}: ${r.question}${r.reason ? ` (${r.reason})` : ""}`);
  }

  await save();
  console.log(`\nSaved to ${out}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
