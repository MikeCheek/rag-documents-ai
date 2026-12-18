// Runs agent test cases against a running Reading Room through an automation
// endpoint, and checks each saved answer: first source, tools called and their
// arguments, failed calls, words in the answer, its language and its time.
//
//   RR_ENDPOINT=http://localhost:3880/api/endpoints/<name> RR_ENDPOINT_TOKEN=rr_... \
//     node scripts/eval-agent-http.mjs eval/agent-cases.json [--only=id,id] [--keep]
//
// The endpoint needs POST /chat and GET /chats/{id}. With DELETE /chats/{id}
// the test chats are deleted afterwards (--keep leaves them); with
// GET /mcp-servers, cases that need an MCP server are skipped when it isn't
// enabled. Results are also appended to eval/results/agent-http.jsonl.
//
// --scores posts each case's result to Langfuse as a score on that answer's
// trace ("agent-suite": pass or fail, with the failures as the comment), so
// a run can be filtered and compared there. It needs tracing on in the app
// and LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY in this script's environment
// (LANGFUSE_PUBLIC_URL if Langfuse isn't at http://127.0.0.1:3100).
import { appendFile, mkdir, readFile } from "node:fs/promises";

const endpoint = new URL(process.env.RR_ENDPOINT ?? "");
const token = process.env.RR_ENDPOINT_TOKEN;
if (!token || !/^\/api\/endpoints\/[a-z0-9-]+\/?$/.test(endpoint.pathname) || endpoint.search || endpoint.hash ||
    endpoint.username || endpoint.password || (endpoint.protocol !== "https:" &&
      !(endpoint.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)))) {
  throw new Error("Set RR_ENDPOINT to an HTTPS or local automation URL and RR_ENDPOINT_TOKEN to its bearer token.");
}
const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith("--"));
if (!file) throw new Error("Pass a JSON case file to eval-agent-http.mjs.");
const only = args.find(arg => arg.startsWith("--only="))?.slice(7).split(",").filter(Boolean);
const keep = args.includes("--keep");
const scores = args.includes("--scores");
const langfuseUrl = (process.env.LANGFUSE_PUBLIC_URL || "http://127.0.0.1:3100").replace(/\/+$/, "");
if (scores && !(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY)) {
  throw new Error("--scores needs LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY.");
}

/** Records a case's result on its trace in Langfuse. */
async function postScore(traceId, line) {
  const auth = Buffer.from(`${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`).toString("base64");
  const response = await fetch(`${langfuseUrl}/api/public/scores`, {
    method: "POST",
    headers: { authorization: `Basic ${auth}`, "content-type": "application/json" },
    body: JSON.stringify({
      traceId, name: "agent-suite", dataType: "BOOLEAN", value: line.pass ? 1 : 0,
      comment: `${line.id}${line.failures.length ? `: ${line.failures.join("; ")}` : ""}`.slice(0, 1000),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Langfuse score failed: HTTP ${response.status}`);
}

const isStrings = value => Array.isArray(value) && value.every(item => typeof item === "string");
const optional = (value, check) => value === undefined || check(value);
const isNumber = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isToolArgs = value => value && typeof value === "object" && !Array.isArray(value) &&
  Object.values(value).every(entry => entry && typeof entry === "object" && !Array.isArray(entry));
const isToolKeys = value => value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(isStrings);

const cases = JSON.parse((await readFile(file, "utf8")).replace(/^﻿/, ""));
if (!Array.isArray(cases) || !cases.length || cases.some(test => typeof test?.id !== "string" ||
    typeof test.query !== "string" ||
    !optional(test.source, value => ["docs", "web", "both", "none"].includes(value)) ||
    !optional(test.thread, value => typeof value === "string") ||
    !optional(test.documentIds, isStrings) ||
    !optional(test.answerIncludes, isStrings) ||
    !optional(test.answerIncludesAny, isStrings) ||
    !optional(test.answerExcludes, isStrings) ||
    !optional(test.tools, isStrings) ||
    !optional(test.toolsAny, isStrings) ||
    !optional(test.noTools, isStrings) ||
    !optional(test.maxToolCalls, isNumber) ||
    !optional(test.toolArgs, isToolArgs) ||
    !optional(test.toolArgsExclude, isToolKeys) ||
    !optional(test.lastCallSucceeds, isStrings) ||
    !optional(test.maxSeconds, isNumber) ||
    !optional(test.answerLanguage, value => value === "it") ||
    !optional(test.requiresMcp, value => typeof value === "string"))) {
  throw new Error("Each case needs an id and a query; see docs/guide/11-benchmarks.md for the optional checks.");
}

const base = endpoint.href.replace(/\/$/, "");
async function call(path, body, method = body === undefined ? "GET" : "POST") {
  const response = await fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) throw new Error(`Endpoint returned HTTP ${response.status} for ${method} ${path}.`);
  return response;
}

const manifest = await (await call("")).json();
for (const required of ["POST /chat", "GET /chats/{id}"]) {
  if (!manifest.operations.includes(required)) throw new Error(`Grant ${required} to the automation endpoint.`);
}
const canDelete = manifest.operations.includes("DELETE /chats/{id}");
let mcpServers = null;
if (manifest.operations.includes("GET /mcp-servers")) {
  const { servers } = await (await call("/mcp-servers")).json();
  mcpServers = new Set(servers.filter(server => server.enabled).map(server => server.name));
}

// "search_flights" matches "lastminute-com__search_flights"; a full name matches only itself.
const sameTool = (name, wanted) => name === wanted || (!wanted.includes("__") && name.split("__").at(-1) === wanted);
const isMcp = name => name.includes("__");
const hasWord = (text, term) => text.toLowerCase().includes(term.toLowerCase());
// Rough language check: an Italian answer uses several of these words.
const ITALIAN = /\b(il|lo|la|gli|le|di|del|della|che|per|con|sono|è|un|una|non|più|questo|questa|voli|volo)\b/gi;

function check(test, answer) {
  const steps = answer.agentSteps ?? [];
  const calls = steps.filter(step => step.type === "tool_call");
  const results = new Map(steps.filter(step => step.type === "tool_result").map(step => [step.id, step]));
  const names = calls.map(call => call.name);
  const failures = [];
  const route = answer.agentOptions?.route;
  if (route && route.finished !== true) failures.push("the agent didn't finish");
  if (test.source && route?.firstSource !== test.source) failures.push(`first source ${route?.firstSource ?? "unknown"}, expected ${test.source}`);
  for (const wanted of test.tools ?? []) if (!names.some(name => sameTool(name, wanted))) failures.push(`didn't call ${wanted}`);
  if (test.toolsAny && !names.some(name => test.toolsAny.some(wanted => sameTool(name, wanted)))) {
    failures.push(`called none of ${test.toolsAny.join(", ")}`);
  }
  for (const banned of test.noTools ?? []) {
    const hit = names.find(name => banned === "mcp" ? isMcp(name) : sameTool(name, banned));
    if (hit) failures.push(`called ${hit}`);
  }
  if (test.maxToolCalls !== undefined && calls.length > test.maxToolCalls) failures.push(`${calls.length} tool calls, at most ${test.maxToolCalls}`);
  // toolArgs: the last call of each tool must have these values (case-insensitive for text).
  for (const [tool, expected] of Object.entries(test.toolArgs ?? {})) {
    const last = calls.filter(call => sameTool(call.name, tool)).at(-1);
    if (!last) continue;
    for (const [key, value] of Object.entries(expected)) {
      const actual = last.arguments?.[key];
      const same = typeof value === "string" && typeof actual === "string" ? actual.toLowerCase() === value.toLowerCase() : actual === value;
      if (!same) failures.push(`${tool}.${key} was ${JSON.stringify(actual)}, expected ${JSON.stringify(value)}`);
    }
  }
  // toolArgsExclude: filters nobody asked for, on any call of the tool.
  for (const [tool, keys] of Object.entries(test.toolArgsExclude ?? {})) {
    for (const call of calls.filter(call => sameTool(call.name, tool))) {
      for (const key of keys) {
        const value = call.arguments?.[key];
        if (value !== undefined && value !== null && value !== "") failures.push(`${tool} set ${key}=${JSON.stringify(value)}`);
      }
    }
  }
  for (const tool of test.lastCallSucceeds ?? []) {
    const last = calls.filter(call => sameTool(call.name, tool)).at(-1);
    if (last && results.get(last.id)?.success !== true) failures.push(`last ${tool} call failed`);
  }
  const content = answer.content ?? "";
  for (const term of test.answerIncludes ?? []) if (!hasWord(content, term)) failures.push(`answer lacks "${term}"`);
  if (test.answerIncludesAny && !test.answerIncludesAny.some(term => hasWord(content, term))) {
    failures.push(`answer has none of ${test.answerIncludesAny.map(term => `"${term}"`).join(", ")}`);
  }
  for (const term of test.answerExcludes ?? []) if (hasWord(content, term)) failures.push(`answer contains "${term}"`);
  if (test.answerLanguage === "it" && (content.match(ITALIAN) ?? []).length < 5) failures.push("answer isn't in Italian");
  if (test.maxSeconds !== undefined && (answer.durationMs ?? Infinity) > test.maxSeconds * 1000) {
    failures.push(`took ${Math.round((answer.durationMs ?? 0) / 1000)} s, at most ${test.maxSeconds} s`);
  }
  const failedCalls = calls.filter(call => results.get(call.id)?.success === false).map(call => call.name);
  return { failures, tools: names, failedCalls, policy: route?.policyVersion, firstSource: route?.firstSource };
}

await mkdir("eval/results", { recursive: true });
const runAt = new Date().toISOString();
const chats = new Map();
const created = new Set();
let passed = 0, failed = 0, skipped = 0;
for (const test of cases) {
  if (only && !only.includes(test.id)) continue;
  if (test.requiresMcp && mcpServers && !mcpServers.has(test.requiresMcp)) {
    skipped++;
    console.log(JSON.stringify({ id: test.id, skipped: `MCP server ${test.requiresMcp} isn't enabled` }));
    continue;
  }
  const chatId = test.thread ? chats.get(test.thread) : undefined;
  let line;
  try {
    const response = await call("/chat", { mode: "agent", query: test.query, chatId, documentIds: test.documentIds });
    const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
    const id = chatId ?? events.find(event => event.type === "chat")?.chat?.id;
    if (id) created.add(id);
    const streamError = events.find(event => event.type === "error");
    if (streamError) throw new Error(`Agent returned a stream error: ${streamError.error ?? streamError.message ?? "unknown"}`);
    const messageId = events.find(event => event.type === "done")?.messageId;
    if (!id || !messageId) throw new Error("Agent stream did not provide a saved answer.");
    if (test.thread) chats.set(test.thread, id);
    const record = await (await call(`/chats/${encodeURIComponent(id)}`)).json();
    const answer = record.messages.find(message => message.id === messageId);
    if (!answer) throw new Error("The saved answer wasn't found.");
    const result = check(test, answer);
    line = { id: test.id, pass: result.failures.length === 0, failures: result.failures, seconds: Math.round((answer.durationMs ?? 0) / 1000),
      firstSource: result.firstSource, tools: result.tools, failedCalls: result.failedCalls, policy: result.policy,
      answer: (answer.content ?? "").slice(0, 300), ...(answer.agentOptions?.traceUrl && { trace: answer.agentOptions.traceUrl }) };
  } catch (error) {
    line = { id: test.id, pass: false, failures: [error.message] };
  }
  if (line.pass) passed++; else failed++;
  const traceId = line.trace?.split("/").at(-1);
  if (scores && traceId) await postScore(traceId, line).catch(error => console.error(error.message));
  console.log(JSON.stringify(line));
  await appendFile("eval/results/agent-http.jsonl", `${JSON.stringify({ runAt, ...line })}\n`);
}

if (canDelete && !keep) {
  for (const id of created) await call(`/chats/${encodeURIComponent(id)}`, undefined, "DELETE").catch(error => console.error(error.message));
} else if (created.size) {
  console.log(`Kept ${created.size} test chat(s)${canDelete ? "" : ": grant DELETE /chats/{id} to remove them automatically"}.`);
}
console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ""}.`);
if (failed) process.exitCode = 1;
