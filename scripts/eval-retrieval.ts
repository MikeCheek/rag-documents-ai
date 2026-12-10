// Measures retrieval quality on your own documents, for every combination
// of query optimization and reranking, so a settings change (or a code
// change to chunking/search) can be judged by numbers instead of by feel.
//
//   cp eval/questions.example.json eval/questions.json   # then edit it
//   npm run eval                     # off/local query optimization
//   npm run eval -- --llm            # also the LLM rewrite (1 OpenRouter call per question)
//   npm run eval -- path/to/file.json
//   npm run eval -- --check          # also the retrieval check (answerable or not?)
//   npm run eval -- --no-cohere      # skip Cohere even when a key is set (check included)
//   npm run eval -- --check --check-rerank bm25   # the check with a given rerank mode
//   npm run eval:generate            # writes eval/questions.json from your documents
//
// Each case names the document that answers the question and, optionally,
// a phrase the answering passage must contain. Uses your real database and
// local embedding model; documents must already be uploaded. Cohere is
// included when COHERE_API_KEY is set (1 call per question).
//
// Note: like real chats, runs are logged as API usage and bump the
// passage-usage counters shown in the Ledger.

import { readFile } from "node:fs/promises";
import { config } from "dotenv";

config({ path: ".env.local" });
config();

async function main() {
  const args = process.argv.slice(2);
  const includeLlm = args.includes("--llm");
  const includeCheck = args.includes("--check");
  const file = args.find((a) => !a.startsWith("--")) ?? "eval/questions.json";

  const { validateCases, firstHitRank, summarize, summarizeChecks } = await import("@/lib/eval/score");
  const { checkAndCorrect } = await import("@/lib/rag/sufficiency");
  const { runRetrievalPipeline } = await import("@/lib/rag/pipeline");
  const { getSettings } = await import("@/lib/rag/settings");
  const { TimingCollector } = await import("@/lib/rag/timing");

  let raw: string;
  try {
    raw = await readFile(file, "utf-8");
  } catch {
    console.error(`No eval file at ${file}. Copy eval/questions.example.json to eval/questions.json and edit it.`);
    process.exit(1);
  }
  const allCases = validateCases(JSON.parse(raw));
  const cases = allCases.filter((c) => !c.unanswerable);
  const base = await getSettings();

  const optimizations = (["off", "local", ...(includeLlm ? ["llm"] : [])] as const);
  // --no-cohere skips Cohere even with a key (each question is one API call).
  const useCohere = !!process.env.COHERE_API_KEY && !args.includes("--no-cohere");
  const reranks = (["off", "bm25", "local", ...(useCohere ? ["cohere"] : [])] as const);

  console.log(
    `${cases.length} question(s) from ${file}` +
      (allCases.length > cases.length ? ` (+${allCases.length - cases.length} unanswerable, used by --check)` : "") +
      "\n"
  );
  const rows: string[][] = [];
  const misses = new Map<string, string[]>();

  for (const queryOptimization of optimizations) {
    for (const rerankMethod of reranks) {
      const settings = { ...base, queryOptimization, rerankMethod } as typeof base;
      const ranks: (number | null)[] = [];
      const started = Date.now();
      for (const c of cases) {
        const { sources } = await runRetrievalPipeline(c.question, [], null, settings, () => {}, new TimingCollector());
        const rank = firstHitRank(c, sources);
        ranks.push(rank);
        if (rank === null) {
          const key = c.question;
          misses.set(key, [...(misses.get(key) ?? []), `${queryOptimization}/${rerankMethod}`]);
        }
      }
      const s = summarize(ranks);
      const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(5);
      const perQuestion = `${((Date.now() - started) / Math.max(1, cases.length) / 1000).toFixed(2)}s`;
      rows.push([queryOptimization.padEnd(6), rerankMethod.padEnd(7), pct(s.hitAt1), pct(s.hitAtK), s.mrr.toFixed(2).padStart(5), perQuestion.padStart(8)]);
    }
  }

  console.log("query   rerank   hit@1  hit@5   MRR   time/question");
  for (const r of rows) console.log(r.join("  "));

  if (misses.size) {
    console.log("\nMissed (not in the top 5 passages):");
    for (const [q, configs] of misses) console.log(`  - ${q}\n      under: ${configs.join(", ")}`);
  }

  if (includeCheck) {
    // With your saved settings: does the check pass questions the
    // documents answer, and flag the ones they don't? --no-cohere swaps
    // Cohere for BM25 here too, and --check-rerank <mode> picks the mode.
    const pick = args[args.indexOf("--check-rerank") + 1];
    const checkRerank =
      args.includes("--check-rerank") && ["off", "bm25", "local", "cohere"].includes(pick)
        ? (pick as typeof base.rerankMethod)
        : base.rerankMethod === "cohere" && !useCohere
          ? "bm25"
          : base.rerankMethod;
    const checkSettings = { ...base, rerankMethod: checkRerank } as typeof base;
    console.log(`\nRetrieval check (${checkSettings.queryOptimization}/${checkSettings.rerankMethod}):`);
    const results: { unanswerable: boolean; verdict: "yes" | "partly" | "no" | null }[] = [];
    const wrong: string[] = [];
    for (const c of allCases) {
      const { sources, rerankMethod } = await runRetrievalPipeline(c.question, [], null, checkSettings, () => {}, new TimingCollector());
      const outcome = await checkAndCorrect({
        query: c.question,
        sources,
        rerankMethod,
        settings: checkSettings,
        gradeMaxChars: 8_000,
        onStage: () => {},
      });
      const verdict = outcome.check?.verdict ?? null;
      results.push({ unanswerable: !!c.unanswerable, verdict });
      if (verdict && (c.unanswerable ? verdict === "yes" : verdict === "no")) {
        wrong.push(`${c.unanswerable ? "unanswerable, judged yes" : "answerable, judged no"}: ${c.question}`);
      }
    }
    const s = summarizeChecks(results);
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "n/a");
    console.log(`  answerable passed:    ${s.answerablePassed}/${s.answerable} (${pct(s.answerablePassed, s.answerable)})`);
    console.log(`  unanswerable flagged: ${s.unanswerableFlagged}/${s.unanswerable} (${pct(s.unanswerableFlagged, s.unanswerable)})`);
    if (s.unchecked) console.log(`  not checked (a check call failed): ${s.unchecked}`);
    for (const w of wrong) console.log(`  - ${w}`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
