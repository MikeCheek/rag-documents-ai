// Compare the real Agent loop with fictional data, local embeddings and replayed web evidence.
import { count } from "drizzle-orm";
import { chunksTable, documentsTable, getDb } from "@/db";
import { runAgentLoop } from "@/lib/agent/loop";
import { currentEmbeddingModel, generateEmbeddings } from "@/lib/rag/embeddings";
import { getSettings } from "@/lib/rag/settings";
import { TimingCollector } from "@/lib/rag/timing";
import type { HistoryMessage } from "@/lib/rag/chats";
import type { SourceRoute } from "@/lib/agent/route";

type Case = { id: string; route: SourceRoute; query: string; history?: HistoryMessage[] };

const pilotCases: Case[] = [
  { id: "local-document", route: "docs", query: "According to my Cedar operations guide, what is the inspection code and its expiry date?" },
  { id: "current-web", route: "web", query: "Search the web for the latest Northpoint water bulletin. What are its level and verification code?" },
  { id: "document-and-web", route: "both", query: "Compare the water alert threshold in my Cedar operations guide with the latest Northpoint water level from the web. Is its level above the threshold? Include both figures." },
  { id: "direct", route: "none", query: "Rewrite cedar and birch in capitals. Return just the transformed text." },
];

const pilotGuide = "Cedar operations guide. The inspection code is CEDAR-F6 and it expires on 30 September 2027. " +
  "Cedar's water alert threshold for the Northpoint gauge is 27 centimeters. " +
  "A water alert is required when the latest Northpoint gauge level exceeds that threshold.";

const holdoutCases: Case[] = [
  { id: "superseded-rule", route: "docs", query: "According to my Harbor field manual, when does the north gate open under the revised schedule, and which pass is accepted?" },
  { id: "prior-document-followup", route: "docs", query: "And what about an applicant with 11 completed hours?", history: [
    { role: "user", content: "What does my Harbor field manual say about reserve crew eligibility?" },
    { role: "assistant", content: "The Harbor field manual describes a minimum number of completed training hours." },
  ] },
  { id: "missing-document-value", route: "docs", query: "Does my Harbor field manual specify a badge replacement fee?" },
  { id: "bulletin-check", route: "web", query: "Search the web for the latest Port Rill bulletin. Give its queue size and radio code." },
  { id: "compare-limit", route: "both", query: "Compare the threshold in my Harbor field manual with the latest queue size in the Port Rill bulletin on the web. Is there a queue alert? Include both figures." },
  { id: "mixed-no-alert", route: "both", query: "Compare the south-dock threshold in my Harbor field manual with the latest south-dock queue in the Port Rill bulletin online. Should the south dock issue a queue alert?" },
  { id: "exact-uppercase", route: "none", query: "Convert exactly this text to uppercase: fern-and-alder. Output only the converted text." },
  { id: "preserve-duplicates", route: "none", query: "Sort the words slate, ash, slate, pine alphabetically. Keep duplicates. Return CSV with no spaces or other text." },
];

const holdoutGuide = "The Harbor field manual. The 2024 north gate schedule allowed entry at 08:15 with a paper pass. " +
  "The final revised schedule supersedes it and takes effect immediately: entry starts at 09:45 and requires an electronic pass. " +
  "Reserve crew applicants are eligible only after completing at least 12 hours of training. " +
  "The Port Rill north dock issues a queue alert when more than 35 ships are waiting. " +
  "The south dock issues its own queue alert when more than 11 ships are waiting at that dock. No badge replacement fee is listed.";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!/^\/rag_agent_sandbox_\d+$/.test(url.pathname) || !["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error("Use a new local database named rag_agent_sandbox_<number> for this test.");
  }
  const model = process.env.BENCH_FREE_MODEL ?? "nvidia/nemotron-3.5-lightning:free";
  const compareLocalProfiles = process.env.BENCH_AGENT_LOCAL_PROFILES === "1";
  const holdout = process.env.BENCH_AGENT_SET === "holdout";
  const selectedIds = process.env.BENCH_AGENT_CASES?.split(",");
  const cases = (holdout ? holdoutCases : pilotCases).filter(test => !selectedIds || selectedIds.includes(test.id));
  if (!cases.length) throw new Error("No benchmark cases matched BENCH_AGENT_CASES.");
  const guide = holdout ? holdoutGuide : pilotGuide;
  const guideName = holdout ? "Harbor field manual" : "Cedar operations guide";
  const webResults = new Map<string, string[]>([["web_search", [holdout
    ? "Synthetic Port Rill bulletin, 14 December 2026. North dock queue: 41 ships. South dock queue: 8 ships. Radio code: RILL-N7."
    : "Synthetic Northpoint water bulletin, 14 December 2026. Latest gauge level: 31 centimeters. Verification code: NORTH-P9."]]]);
  if (!compareLocalProfiles && (!model.endsWith(":free") || !process.env.OPENROUTER_API_KEY)) {
    throw new Error("An OpenRouter key and fixed :free model are required.");
  }
  const localUrl = "http://127.0.0.1:3500/v1";
  const inventory = await fetch(`${localUrl}/models`, { signal: AbortSignal.timeout(10000), headers: {
    Authorization: `Bearer ${process.env.LOCAL_LLM_API_KEY ?? "local"}`,
  } });
  if (!inventory.ok) throw new Error(`Local model inventory returned HTTP ${inventory.status}.`);
  const localModel = (await inventory.json()).data?.[0]?.id;
  if (typeof localModel !== "string") throw new Error("Start a local model before running the sandbox.");

  const db = getDb();
  try {
    const [existing] = await db.select({ documents: count() }).from(documentsTable);
    if (existing.documents !== 0) throw new Error("The benchmark database must have an empty Shelf.");
    const [embedding] = await generateEmbeddings([guide]);
    const [document] = await db.insert(documentsTable).values({
      name: guideName, fileType: "txt", status: "ready", chunkCount: 1,
      charCount: guide.length, embeddingModel: currentEmbeddingModel(),
    }).returning({ id: documentsTable.id });
    await db.insert(chunksTable).values({ documentId: document.id, chunkIndex: 0, content: guide, embedding });

    const defaults = await getSettings();
    const common = { ...defaults, rerankMethod: "bm25" as const, agentMaxSteps: 4, searxngBaseUrl: "http://127.0.0.1:1" };
    const callbacks = { onStage() {}, onStep() {}, onToken() {}, onTokenReset() {}, onSources() {} };
    console.log(JSON.stringify({ kind: "configuration", localModel, model, compareLocalProfiles, holdout, cases: cases.length }));
    for (const [index, test] of cases.entries()) {
      const other = compareLocalProfiles ? "fast-local" : "remote";
      for (const provider of index % 2 ? [other, "local"] : ["local", other]) {
        const settings = { ...common, localLlm: provider !== "remote" ? { baseUrl: localUrl, model: localModel } : null, openrouterModel: model };
        try {
          const timing = new TimingCollector();
          const started = performance.now();
          const result = await runAgentLoop(test.query, test.history ?? [], null, "", settings, callbacks, timing, {
            routingMode: "on", replayEvaluation: { webResults, fastLocal: provider === "fast-local" },
            abortSignal: AbortSignal.timeout(150000),
          });
          console.log(JSON.stringify({ id: test.id, provider, expected: test.route, planned: result.route?.route,
            actual: result.replay?.firstSource, finished: result.replay?.finished, calls: result.llmCallCount,
            tools: result.steps.flatMap(step => step.type === "tool_call" ? [step.name] : []),
            seconds: Math.round(performance.now() - started) / 1000,
            roundsMs: timing.getAll().filter(entry => entry.stage === "llm_call").map(entry => entry.durationMs),
            answer: result.finalContent }));
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          console.log(JSON.stringify({ id: test.id, provider, error: error instanceof Error ? error.name : "Error", status }));
          process.exitCode = 1;
        }
      }
    }
  } finally {
    await db.$client.end();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
