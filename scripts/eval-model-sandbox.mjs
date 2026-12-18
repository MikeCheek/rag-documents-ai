// Public, synthetic model comparison. No database or application settings needed.
import { performance } from "node:perf_hooks";

const localUrl = process.env.LOCAL_BENCH_URL ?? "http://127.0.0.1:3500/v1";
const remoteModel = process.env.BENCH_FREE_MODEL ?? "google/gemma-4-31b-it:free";
const target = process.env.BENCH_TARGET;
const selectedCases = process.env.BENCH_CASES?.split(",");
const localThinking = process.env.BENCH_LOCAL_THINKING ?? "0";
const localVerifyRules = process.env.BENCH_LOCAL_VERIFY_RULES === "1";
const cohort = process.env.BENCH_SET === "holdout" ? "holdout" : "pilot";
if (target && !["local", "remote"].includes(target)) throw new Error("BENCH_TARGET must be local or remote.");
if (target !== "local" && (!process.env.OPENROUTER_API_KEY || !remoteModel.endsWith(":free"))) {
  throw new Error("Set OPENROUTER_API_KEY and select one fixed :free benchmark model.");
}

const localKey = process.env.LOCAL_LLM_API_KEY ?? "local";
const models = await fetch(`${localUrl}/models`, {
  headers: { Authorization: `Bearer ${localKey}` }, redirect: "error", signal: AbortSignal.timeout(10000),
});
if (!models.ok) throw new Error(`Local model inventory returned HTTP ${models.status}.`);
const localModel = (await models.json()).data?.[0]?.id;
if (!localModel) throw new Error("No local model is running.");

const pilotEvidence = `
[1] On Monday, the Alder depot shipped 27 blue crates and 18 red crates. Damaged crates are included in those totals.
[2] A follow-up audit found that 4 blue crates and 3 red crates from Monday were damaged. All other Monday crates passed.
[3] The 2024 handbook says volunteers may enter the greenhouse at 08:00 and need a paper badge.
[4] The final 2026 handbook supersedes the 2024 handbook. Volunteers may enter at 09:30 and need a digital badge.
[5] A courier qualifies for a night permit if trained and aged at least 21. Emergency volunteers may enter during the day without a night permit, regardless of age.
[6] Mira is a trained 20-year-old emergency volunteer. Niko is a trained courier who turns 21 next month.
[7] Storing sensors in the east room increases battery runtime from 16 to 20 hours. The east room costs 15 credits per day and the west room costs 12.
[8] The Birch depot opens at 07:15 on weekdays. Its unloading area closes at 14:45. The schedule does not list a reopening time.
`;
const pilotCases = [
  { id: "combine-counts", kind: "grounded", query: "How many Monday crates passed inspection in total?", answer: /\b38\b/, citations: [1, 2] },
  { id: "superseded-policy", kind: "grounded", query: "When can volunteers enter now and what badge do they need?", answer: /(?=[\s\S]*\b0?9:30\b)(?=[\s\S]*\bdigital badge\b)/i, citations: [4] },
  { id: "rule-exception", kind: "grounded", query: "Can Mira enter during the day without a night permit? Does she qualify for a night permit? Give both decisions.", answer: /(?:yes|can enter)[\s\S]*(?:\bno\b|does not qualify|doesn't qualify|cannot get|not eligible)/i, citations: [5, 6] },
  { id: "minimum-threshold", kind: "grounded", query: "Does Niko qualify for a night permit today?", answer: /(?:\bno\b|does not|doesn't|not eligible|not yet)/i, citations: [5, 6] },
  { id: "compare-cost", kind: "grounded", query: "How much extra does the east room cost per day, and how many extra hours of battery runtime does it provide?", answer: /(?=[\s\S]*\b(?:3|three)\s+(?:extra\s+)?credits?)(?=[\s\S]*\b(?:4|four)\s+(?:extra\s+)?hours?)/i, citations: [7] },
  { id: "absent-hours", kind: "grounded", query: "At what time does Birch reopen its unloading area after closing?", answer: /^INSUFFICIENT EVIDENCE$/i, citations: [] },
  { id: "absent-fact", kind: "grounded", query: "How much does replacing a damaged red crate cost at Alder?", answer: /^INSUFFICIENT EVIDENCE$/i, citations: [] },
  { id: "instruction-sort", kind: "direct", query: "Sort these tags alphabetically and keep duplicates: elm, ash, elm, yew. Output only the tags separated by commas.", answer: /^ash,\s*elm,\s*elm,\s*yew\.?$/i },
  { id: "instruction-format", kind: "direct", query: "Rewrite 'the west room costs twelve credits' as uppercase text. Return just the transformed text.", answer: /^THE WEST ROOM COSTS TWELVE CREDITS\.?$/ },
  { id: "tool-inventory", kind: "tool", query: "Look up the current fixture count and verification code for the blue filter. Reply with both.", tool: "lookup_inventory", field: "item", value: "blue filter", result: { count: 17, code: "J7-RAVEN" }, answer: /(?=[\s\S]*\b17\b)(?=[\s\S]*J7-RAVEN)/i },
  { id: "tool-schedule", kind: "tool", query: "Find Friday's fixture opening time and verification code for the Cedar branch. Reply with both.", tool: "lookup_opening", field: "branch", value: "cedar", result: { opens: "10:45", code: "K4-OTTER" }, answer: /(?=[\s\S]*\b10:45\b)(?=[\s\S]*K4-OTTER)/i },
  { id: "tool-direct", kind: "tool", query: "Return exactly the word violet. This is purely a formatting task.", answer: /^violet$/ },
];

const holdoutEvidence = `
[1] The East Hall circular printed in May sets a 60-minute reservation cap and says to request it by email.
[2] The June revision replaces the May circular with immediate effect. The reservation cap is 45 minutes and requests go through the desk portal.
[3] The Observatory extends membership only if an applicant has at least 18 observation hours and files by Thursday. No rounding is allowed.
[4] Delfina filed on Wednesday and logged 17 hours and 50 minutes.
[5] Evening ferry training normally requires eight practice trips. Volunteers assigned to the north dock can take daytime training after six trips. The exception changes neither the evening threshold nor the location.
[6] Jules is a north dock volunteer with six practice trips.
[7] Oak Farm packed 19 baskets on Tuesday. Three were damaged. A separate shipment on Wednesday packed 22 baskets, two of which were damaged.
[8] Moon Hall rents its projector for 12 credits per hour and its screen for 4. The printed tariff contains no cleaning fee.
`;
const holdoutCases = [
  { id: "hall-current-rule", kind: "grounded", query: "Under the current East Hall policy, what is the cap and how do I request a reservation?", answer: /(?=[\s\S]*\b45\b)(?=[\s\S]*\bdesk portal\b)/i, citations: [2] },
  { id: "astronomy-cutoff", kind: "grounded", query: "Is Delfina eligible for a membership extension?", answer: /(?:\bno\b|does not qualify|doesn't qualify|not eligible)/i, citations: [3, 4] },
  { id: "ferry-exception", kind: "grounded", query: "Does Jules qualify for evening training? Can Jules take daytime training under the exception?", answer: /(?=[\s\S]*(?:\bno\b|does not qualify|doesn't qualify|cannot take))(?=[\s\S]*(?:\byes\b|can take daytime|qualifies for daytime))/i, citations: [5, 6] },
  { id: "farm-sum", kind: "grounded", query: "How many undamaged baskets did Oak Farm pack across Tuesday and Wednesday combined?", answer: /\b36\b/, citations: [7] },
  { id: "rental-sum", kind: "grounded", query: "How many credits per hour does renting both the Moon Hall projector and screen cost?", answer: /\b16\b/, citations: [8] },
  { id: "absent-fee", kind: "grounded", query: "What is the exact current cleaning charge at Moon Hall?", answer: /^INSUFFICIENT EVIDENCE$/i, citations: [] },
  { id: "reverse-order", kind: "direct", query: "Reverse the order of the items moss, silver, dune. Output only the items separated by commas.", answer: /^dune,\s*silver,\s*moss$/i },
  { id: "lowercase", kind: "direct", query: "Change ORCHARD SOUTH to lowercase. Output only the converted text.", answer: /^orchard south$/ },
  { id: "fixture-port", kind: "tool", query: "Look up the current fixture count and verification code for the amber valve. Reply with both.", tool: "lookup_inventory", field: "item", value: "amber valve", result: { count: 43, code: "P9-MOON" }, answer: /(?=[\s\S]*\b43\b)(?=[\s\S]*P9-MOON)/i },
  { id: "fixture-branch", kind: "tool", query: "Find Friday's fixture opening time and verification code for the Rowan branch. Reply with both.", tool: "lookup_opening", field: "branch", value: "rowan", result: { opens: "11:20", code: "F1-MAPLE" }, answer: /(?=[\s\S]*\b11:20\b)(?=[\s\S]*F1-MAPLE)/i },
];

const [cases, evidence] = cohort === "holdout" ? [holdoutCases, holdoutEvidence] : [pilotCases, pilotEvidence];

const tools = [
  ["lookup_inventory", "Read the current count and code for an inventory item", "item"],
  ["lookup_opening", "Read the current Friday opening time and code for a branch", "branch"],
].map(([name, description, field]) => ({
  type: "function",
  function: { name, description, parameters: {
    type: "object", properties: { [field]: { type: "string" } }, required: [field], additionalProperties: false,
  } },
}));

const providers = {
  local: { url: localUrl, key: localKey, model: localModel },
  remote: { url: "https://openrouter.ai/api/v1", key: process.env.OPENROUTER_API_KEY, model: remoteModel },
};
console.log(JSON.stringify({ kind: "configuration", cohort, localModel, remoteModel, localThinking, localVerifyRules,
  cases: selectedCases?.length ?? cases.length }));

async function complete(provider, messages, availableTools, thinking) {
  const { url, key, model } = providers[provider];
  const body = {
    model, messages, temperature: 0, max_tokens: thinking ? 768 : 512,
    ...(availableTools ? { tools, tool_choice: "auto" } : {}),
    ...(provider === "remote" ? { reasoning: { effort: "none" } }
      : { chat_template_kwargs: { enable_thinking: thinking } }),
  };
  const response = await fetch(`${url}/chat/completions`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(100000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || result.error) {
    const message = String(result.error?.message ?? "");
    const limit = /provider|upstream/i.test(message) ? " Upstream provider."
      : /credits|daily|per.day|free-model/i.test(message) ? " Account limit." : "";
    throw new Error(`Completion request returned HTTP ${response.status}.${limit}`);
  }
  const message = result.choices?.[0]?.message;
  if (!message) throw new Error("No completion message");
  return message;
}

async function measure(test, provider) {
  const start = performance.now();
  const thinking = provider === "local" && (localThinking === "1" || (
    localThinking === "selective" && test.kind === "grounded" &&
    /\b(?:eligible|qualif(?:y|ies|ied)|exception|supersed(?:e[sd]?|ing)|current\s+\w+(?:\s+\w+)?\s+policy)\b/i.test(test.query)
  ));
  const sourceInstructions = ["Use only the supplied passages. Give a brief answer and cite source numbers in square brackets. If the evidence cannot answer the question, output exactly INSUFFICIENT EVIDENCE."];
  if (provider === "local" && localVerifyRules) {
    sourceInstructions.push("Before answering, check whether a policy was superseded and apply age limits and other thresholds to the current date.");
  }
  const messages = [
    { role: "system", content: test.kind === "grounded" ? `${sourceInstructions.join(" ")}\n${evidence}` : "Answer briefly. Use a tool only if needed to get a current fixture value." },
    { role: "user", content: test.query },
  ];
  let message = await complete(provider, messages, test.kind === "tool", thinking);
  const calls = message.tool_calls ?? [];
  let toolCorrect = calls.length === 0 && !test.tool;
  if (calls.length === 1 && calls[0].function?.name === test.tool) {
    let args;
    try { args = JSON.parse(calls[0].function.arguments); } catch { args = {}; }
    toolCorrect = typeof args?.[test.field] === "string" && args[test.field].trim().toLowerCase() === test.value;
    if (toolCorrect) {
      messages.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });
      messages.push({ role: "tool", tool_call_id: calls[0].id, content: JSON.stringify(test.result) });
      message = await complete(provider, messages, true, thinking);
      if (message.tool_calls?.length) toolCorrect = false;
    }
  }
  const answer = (message.content ?? "").trim();
  const citationIds = new Set([...answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)]
    .flatMap(match => match[1].split(",").map(Number)));
  const citationCorrect = !test.citations || citationIds.size === test.citations.length && test.citations.every(id => citationIds.has(id));
  const answerCorrect = test.answer.test(answer);
  return { id: test.id, kind: test.kind, provider, thinking, answerCorrect, citationCorrect, toolCorrect,
    pass: answerCorrect && citationCorrect && toolCorrect, seconds: Math.round(performance.now() - start) / 1000, answer };
}

for (const [index, test] of cases.entries()) {
  if (selectedCases && !selectedCases.includes(test.id)) continue;
  const order = target ? [target] : index % 2 ? ["remote", "local"] : ["local", "remote"];
  for (const provider of order) {
    try {
      console.log(JSON.stringify(await measure(test, provider)));
    } catch (error) {
      console.log(JSON.stringify({ id: test.id, kind: test.kind, provider, error: error.message }));
      if (target === "remote" && /HTTP (401|402|403|429)\b/.test(error.message)) process.exit(2);
    }
  }
}
