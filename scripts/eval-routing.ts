import { appendFile, readFile } from "node:fs/promises";
import { config } from "dotenv";
import { applyToolIntent, chooseRoute, ROUTER_POLICY_VERSION, routingText, SIMILARITY_THRESHOLD, sourceRoute, type Route, type RouteInput } from "@/lib/agent/route";
import { passageContextMode } from "@/lib/rag/passage-context";
import type { HistoryMessage } from "@/lib/rag/chats";
import type { AgentOptions, AgentStep } from "@/types";
import type { RoutingObservation } from "@/lib/agent/observations";
import { median, rightSource, routingGates, type RoutingLabel } from "./routing-gates";

config({ path: ".env.local" });
config();

const labels = ["docs", "web", "both", "none"] as const;
type Label = RoutingLabel;
type Case = {
  question: string;
  label: Label;
  previousQuestion?: string;
  documentIds?: string[];
  split?: string;
  topSimilarity?: number | null;
  baseline?: Label;
  messageId?: number;
  hasAttachment?: boolean;
  recentQuestions?: { query: string; scoped?: boolean }[];
};

let closeDatabase: (() => Promise<void>) | undefined;

async function openDatabase() {
  const { getDb, chatMessagesTable } = await import("@/db");
  const db = getDb();
  closeDatabase = () => db.$client.end();
  return { db, chatMessagesTable };
}

function readCases(raw: unknown): Case[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error("Provide a non-empty array of routing cases.");
  return raw.map((entry, i) => {
    const c = entry as Case | null;
    if (!c || typeof c.question !== "string" || !c.question.trim() || !labels.includes(c.label) ||
        (c.previousQuestion !== undefined && typeof c.previousQuestion !== "string") ||
        (c.documentIds !== undefined && (!Array.isArray(c.documentIds) || c.documentIds.some(id => typeof id !== "string"))) ||
        (c.split !== undefined && typeof c.split !== "string") ||
        (c.topSimilarity !== undefined && c.topSimilarity !== null &&
          (!Number.isFinite(c.topSimilarity) || Math.abs(c.topSimilarity) > 1)) ||
        (c.baseline !== undefined && !labels.includes(c.baseline)) ||
        (c.messageId !== undefined && (!Number.isSafeInteger(c.messageId) || c.messageId < 1)) ||
        (c.hasAttachment !== undefined && typeof c.hasAttachment !== "boolean") ||
        (c.recentQuestions !== undefined && (!Array.isArray(c.recentQuestions) || c.recentQuestions.some(
          entry => !entry || typeof entry.query !== "string" || (entry.scoped !== undefined && typeof entry.scoped !== "boolean")
        )))) {
      throw new Error(`Invalid case at index ${i}.`);
    }
    return c;
  });
}

function report(title: string, cases: Case[], routes: Route[]) {
  console.log(`\n${title}`);
  const rows = [...labels.map(label => ({ label, cases: cases.map((c, i) => c.label === label ? i : -1).filter(i => i >= 0) })),
    { label: "total", cases: cases.map((_, i) => i) }];
  console.table(rows.map(({ label, cases: indices }) => ({
    label,
    count: indices.length,
    exact: indices.filter(i => cases[i].label === routes[i]).length,
    right: indices.filter(i => rightSource(cases[i].label, routes[i])).length,
    wrong: indices.filter(i => routes[i] !== "unsure" && !rightSource(cases[i].label, routes[i])).length,
    unsure: indices.filter(i => routes[i] === "unsure").length,
  })));
}

async function reportObserved(cases: Case[], overHttp: boolean, requireGates: boolean) {
  const ids = cases.map(c => c.messageId);
  if (!ids.every(id => id !== undefined) || new Set(ids).size !== ids.length) {
    throw new Error("--observed requires a distinct assistant messageId on each labeled case.");
  }
  const { MAX_ROUTING_OBSERVATIONS, readRoutingObservations } = await import("@/lib/agent/observations");
  let policyVersion = ROUTER_POLICY_VERSION;
  const rows: RoutingObservation[] = [];
  if (overHttp) {
    const token = process.env.RR_ENDPOINT_TOKEN;
    const url = new URL(process.env.RR_ENDPOINT ?? "");
    if (!token || !/^\/api\/endpoints\/[a-z0-9-]+\/?$/.test(url.pathname) || url.search || url.hash ||
        url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
      throw new Error("Set RR_ENDPOINT and RR_ENDPOINT_TOKEN to a local or HTTPS automation endpoint.");
    }
    url.pathname = `${url.pathname.replace(/\/$/, "")}/agent-routing`;
    for (let offset = 0; offset < ids.length; offset += MAX_ROUTING_OBSERVATIONS) {
      url.searchParams.set("ids", ids.slice(offset, offset + MAX_ROUTING_OBSERVATIONS).join(","));
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` },
        redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`Routing endpoint returned HTTP ${response.status}. Grant GET /agent-routing to the endpoint.`);
      const page = await response.json() as { policyVersion: number; observations: RoutingObservation[] };
      if (offset > 0 && policyVersion !== page.policyVersion) throw new Error("The running router changed during the report. Try again.");
      policyVersion = page.policyVersion;
      rows.push(...page.observations);
    }
  } else {
    await openDatabase();
    rows.push(...await readRoutingObservations(ids));
  }
  const byId = new Map(rows.map(row => [row.id, row]));
  const observations = cases.map(c => {
    const row = byId.get(c.messageId!);
    if (!row) throw new Error(`Assistant message ${c.messageId} lacks recorded routing, duration, or tool steps.`);
    return { ...row, c, createdAt: new Date(row.createdAt) };
  });
  const baseline = observations.filter(o => o.route.mode === "observe");
  const active = observations.filter(o => o.route.mode === "on");
  const routed = active.filter(o => o.route.policyVersion === policyVersion);
  if (active.length !== routed.length) {
    console.log(`Excluded ${active.length - routed.length} active turns from earlier routing policies.`);
  }
  report("Observed baseline", baseline.map(o => o.c), baseline.map(o => o.route.firstSource));
  report(`Observed router (policy ${policyVersion})`, routed.map(o => o.c), routed.map(o => o.route.firstSource));
  for (const [name, cohort] of [["observe", baseline], ["on", routed]] as const) {
    const medianMs = median(cohort.filter(o => o.route.finished).map(o => o.durationMs));
    if (medianMs !== null) console.log(`Median time to a finished answer, ${name}: ${(medianMs / 1000).toFixed(2)}s`);
  }
  const days = baseline.length > 1
    ? (Math.max(...baseline.map(o => +o.createdAt)) - Math.min(...baseline.map(o => +o.createdAt))) / 86_400_000
    : 0;
  console.log(`Observation sample: ${baseline.length} labeled turns over ${days.toFixed(1)} days.`);
  const reviewed = (turns: typeof baseline) => turns.map(turn => ({
    ...turn.route, label: turn.c.label, turnSource: turn.turnSource, durationMs: turn.durationMs,
  }));
  const gates = routingGates(reviewed(baseline), reviewed(routed));
  console.table(gates);
  if (requireGates && Object.values(gates).some(status => !status.startsWith("pass"))) {
    process.exitCode = 1;
  }
}

type PairedRun = {
  id: number;
  mode: "off" | "on";
  source: Label;
  durationMs: number;
  finished: boolean;
  error?: string;
  planned?: Route;
  toolNames?: string[];
  llmCalls?: number;
};

async function runPaired(cases: Case[], args: string[]) {
  const { db, chatMessagesTable } = await openDatabase();
  const { and, desc, eq, lt } = await import("drizzle-orm");
  const { runAgentLoop } = await import("@/lib/agent/loop");
  const { getSettings } = await import("@/lib/rag/settings");
  const { contextLimitsFor, conversationTokens } = await import("@/lib/rag/context-budget");
  const { withAttachment } = await import("@/lib/rag/vision");
  const { TimingCollector } = await import("@/lib/rag/timing");
  const saved = await getSettings();
  if (!saved.localLlm) throw new Error("Paired replay requires a local model for the saved questions.");
  const settings = { ...saved, rerankMethod: "bm25" as const };
  const limits = await contextLimitsFor(settings);
  const output = args.find(arg => arg.startsWith("--output="))?.slice(9) || "eval/results/routing-paired.jsonl";
  const previous = await readFile(output, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const runs: PairedRun[] = previous.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
  const callbacks = { onStage() {}, onStep() {}, onToken() {}, onTokenReset() {}, onSources() {} };
  for (const [index, c] of cases.entries()) {
    if (!c.messageId) throw new Error("Paired replay requires an assistant messageId on each labeled case.");
    const [answer] = await db.select({
      chatId: chatMessagesTable.chatId, role: chatMessagesTable.role, agentOptions: chatMessagesTable.agentOptions,
      agentSteps: chatMessagesTable.agentSteps,
    }).from(chatMessagesTable).where(eq(chatMessagesTable.id, c.messageId));
    if (answer?.role !== "assistant") throw new Error(`Missing assistant answer ${c.messageId}.`);
    const prior = await db.select().from(chatMessagesTable)
      .where(and(eq(chatMessagesTable.chatId, answer.chatId), lt(chatMessagesTable.id, c.messageId),
        eq(chatMessagesTable.isActiveVersion, true)))
      .orderBy(desc(chatMessagesTable.id)).limit(40);
    const current = prior.shift();
    if (current?.role !== "user" || current.content.trim() !== c.question.trim()) {
      throw new Error(`The question for answer ${c.messageId} has changed.`);
    }
    const question = withAttachment(current.content, current.attachment);
    const history = prior.reverse().flatMap<HistoryMessage>(row => {
      if (row.role !== "user" && row.role !== "assistant") return [];
      return [{ role: row.role, content: withAttachment(row.content, row.attachment),
        question: row.content, scoped: Array.isArray(row.documentScope) && row.documentScope.length > 0,
        hasDocumentEvidence: row.role === "assistant" && Array.isArray(row.sources) && row.sources.length > 0 }];
    });
    while (history.length && conversationTokens(null, history, question) > limits.budgetTokens) history.shift();
    const options = answer.agentOptions as AgentOptions | null;
    const webResults = new Map<string, string[]>();
    for (const step of (answer.agentSteps as AgentStep[] | null) ?? []) {
      if (step.type !== "tool_result" || !step.success || !["web_search", "fetch_web_page"].includes(step.name)) continue;
      const results = webResults.get(step.name) ?? [];
      results.push(step.result);
      webResults.set(step.name, results);
    }
    for (const mode of index % 2 ? ["on", "off"] as const : ["off", "on"] as const) {
      if (runs.some(run => run.id === c.messageId && run.mode === mode)) continue;
      const start = performance.now();
      const run: PairedRun = { id: c.messageId, mode, source: "none", finished: false, durationMs: 0 };
      try {
        const result = await runAgentLoop(question, history, null, "", settings, callbacks, new TimingCollector(), {
          routingMode: mode,
          replayEvaluation: { webResults },
          attachmentQuestion: current.attachment ? current.content : undefined,
          documentIds: c.documentIds,
          deepThinking: options?.deepThinking,
          deepResearch: options?.deepResearch,
          abortSignal: AbortSignal.timeout(240_000),
        });
        if (result.replay) ({ firstSource: run.source, finished: run.finished } = result.replay);
        run.planned = result.route?.route;
        run.toolNames = result.steps.flatMap(step => step.type === "tool_call" ? [step.name] : []);
        run.llmCalls = result.llmCallCount;
      } catch (error) {
        run.error = error instanceof Error ? error.name : "UnknownError";
      }
      run.durationMs = Math.round(performance.now() - start);
      await appendFile(output, `${JSON.stringify(run)}\n`);
      runs.push(run);
      console.log(`Question ${index + 1}/${cases.length}, router ${mode}, ${run.finished ? "finished" : run.error ?? "incomplete"}, ${(run.durationMs / 1000).toFixed(2)}s`);
    }
  }
  const paired = cases.filter(c => ["off", "on"].every(mode =>
    runs.some(run => run.id === c.messageId && run.mode === mode && run.finished)));
  console.log(`Completed pairs: ${paired.length}/${cases.length}`);
  for (const mode of ["off", "on"] as const) {
    const cohort = paired.map(c => runs.find(run => run.id === c.messageId && run.mode === mode)!);
    report(`Completed pairs, router ${mode}`, paired, cohort.map(run => run.source));
    const ms = median(cohort.map(run => run.durationMs));
    if (ms !== null) console.log(`Median finished-answer time, router ${mode}: ${(ms / 1000).toFixed(2)}s`);
  }
  if (paired.length !== cases.length) process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find(arg => !arg.startsWith("--")) ?? "eval/routing.json";
  const recorded = args.includes("--recorded");
  const agent = args.includes("--agent");
  const cases = readCases(JSON.parse(await readFile(file, "utf8")));
  if (args.includes("--paired")) {
    await runPaired(cases, args);
    return;
  }
  if (args.includes("--observed")) {
    await reportObserved(cases, args.includes("--http"), args.includes("--require-gates"));
    return;
  }
  const usesDatabase = !recorded || agent;
  if (usesDatabase) await openDatabase();
  const savedSettings = usesDatabase ? await (await import("@/lib/rag/settings")).getSettings() : null;
  const settings = savedSettings && {
    ...savedSettings,
    rerankMethod: args.includes("--local-rerank") ? "bm25" as const : savedSettings.rerankMethod,
  };
  const embeddingModel = process.env.EMBEDDING_MODEL?.trim() || "Xenova/multilingual-e5-small";
  const lookup = recorded ? null : (await import("@/lib/rag/shelf-lookup")).shelfLookup;
  const inputs: RouteInput[] = [];
  for (const c of cases) {
    const previousQuestion = c.recentQuestions?.[0]?.query ?? c.previousQuestion ?? null;
    if (recorded && c.topSimilarity === undefined) throw new Error("--recorded requires topSimilarity on every case.");
    const shelf = await lookup?.(routingText(c.question, c.hasAttachment ? null : previousQuestion, c.recentQuestions?.[0]?.scoped), { documentIds: c.documentIds })
      .catch(error => {
        console.error("Shelf check failed:", error);
        return null;
      });
    inputs.push({
      query: c.question, previousQuestion,
      hasAttachment: c.hasAttachment,
      recentQuestions: c.recentQuestions,
      topSimilarity: recorded ? c.topSimilarity ?? null : shelf?.topSimilarity ?? null,
      hasDocuments: shelf ? shelf.documentCount > 0 : true,
      scoped: !!c.documentIds?.length,
      webAvailable: recorded ? true : !!settings?.searxngBaseUrl,
      embeddingModel,
      passageContext: recorded ? "off" : passageContextMode(),
    });
  }

  // --catalog: as if a catalog tool nearly matched every question (the worst
  // case), so a web search the question only implies is left to the agent.
  const catalog = args.includes("--catalog");
  const routes = inputs.map(input => {
    const decision = chooseRoute(input);
    return (catalog ? applyToolIntent(decision, [], true) : decision).route;
  });
  report(catalog ? "Router only, with a tool catalog" : "Router only", cases, routes);
  if (cases.every(c => c.baseline !== undefined)) {
    const baseline = cases.map(c => c.baseline!);
    const replay = routes.map((route, i) => route === "unsure" ? baseline[i] : route);
    report("Recorded baseline", cases, baseline);
    report("Simulated router with recorded agent as fallback", cases, replay);
    for (const split of new Set(cases.flatMap(c => c.split ? [c.split] : []))) {
      const indices = cases.flatMap((c, i) => c.split === split ? [i] : []);
      report(`Simulated ${split}`, indices.map(i => cases[i]), indices.map(i => replay[i]));
    }
  }
  if (args.includes("--threshold")) {
    const center = Object.hasOwn(SIMILARITY_THRESHOLD, embeddingModel) ? SIMILARITY_THRESHOLD[embeddingModel] : undefined;
    if (center === undefined) throw new Error(`No calibrated threshold for ${embeddingModel}.`);
    for (const offset of [-0.02, -0.01, -0.005, 0, 0.005, 0.01, 0.02]) {
      const threshold = Number((center + offset).toFixed(3));
      report(`Threshold ${threshold}`, cases, inputs.map(input => chooseRoute(input, threshold).route));
    }
  }
  if (agent && settings) {
    const { runAgentLoop } = await import("@/lib/agent/loop");
    const { TimingCollector } = await import("@/lib/rag/timing");
    const measured = { off: [] as Label[], on: [] as Label[] };
    const durations = { off: [] as number[], on: [] as number[] };
    for (const c of cases) {
      for (const routingMode of ["off", "on"] as const) {
        const tools: string[] = [];
        const abortSignal = AbortSignal.timeout(120_000);
        const start = performance.now();
        const recentQuestions = c.recentQuestions ?? (c.previousQuestion ? [{ query: c.previousQuestion }] : []);
        await runAgentLoop(c.question,
          [...recentQuestions].reverse().map(entry => ({ role: "user", content: entry.query, scoped: entry.scoped })), null, "", settings,
          {
            onStage() {}, onToken() {}, onTokenReset() {}, onSources() {},
            onStep(step) { if (step.type === "tool_call") tools.push(step.name); },
          }, new TimingCollector(),
          { documentIds: c.documentIds, routingMode, probeFirstStep: true, abortSignal,
            attachmentQuestion: c.hasAttachment ? c.question : undefined });
        abortSignal.throwIfAborted();
        durations[routingMode].push(performance.now() - start);
        measured[routingMode].push(sourceRoute(tools));
      }
      console.log(`Measured ${measured.on.length}/${cases.length}`);
    }
    report("Model first step without router", cases, measured.off);
    report("Model first step with router (including prefetch)", cases, measured.on);
    for (const mode of ["off", "on"] as const) {
      const medianMs = median(durations[mode]);
      if (medianMs !== null) console.log(`Median first-step latency, router ${mode}: ${(medianMs / 1000).toFixed(2)}s`);
    }
  }
}

main().finally(() => closeDatabase?.()).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
