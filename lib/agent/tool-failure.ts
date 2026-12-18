// When a tool call fails, whose fault was it? A short diagnosis added to the
// failed result, so the model fixes its arguments instead of telling the
// user "nothing was found", or stops retrying a tool that's down.
//
// No model call: the error text, the tool's own schema and the arguments
// are enough to tell the usual cases apart. Seen with lastminute.com's
// flight search: asked for "TUR" (Turin is TRN), it answered "HTTP 422:
// Facilitated search failed or returned nothing", and a local model told
// the user there were no flights.

export type FailureCause = "arguments" | "tool" | "unclear";

export type FailureDiagnosis = {
  cause: FailureCause;
  /** Arguments to fix or double-check, with why. */
  check?: string[];
  /** Tools of the same server that look values up (codes, IDs, places). */
  lookupTools?: string[];
  /** The lookup tool that clearly gives the suspect values (lookupToolForParams): the next round calls it. */
  confirmWith?: string;
  /** Catalog tools the model passed as an argument instead of calling them. */
  misusedTools?: string[];
  advice: string;
};

/** A failure reported in the body rather than as an error: {"success": false, …}. */
export function reportsFailure(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return false;
  try {
    const body = JSON.parse(trimmed);
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    if (body.success === false || body.ok === false || body.status === "error") return true;
    // Only an error and its details, no data.
    const errorOnly = new Set(["error", "message", "timestamp", "code", "status", "details", "detail", "success"]);
    return "error" in body && body.error != null && Object.keys(body).every((key) => errorOnly.has(key));
  } catch {
    return false;
  }
}

const TOOL_SIDE = /\b(?:timed? ?out|timeout|ECONN\w*|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network|unavailable|overloaded|maintenance|rate.?limit|too many requests|quota|internal server error|bad gateway|gateway timeout|HTTP 5\d\d|status 5\d\d|\b5\d\d\b|HTTP 429|\b429\b)/iu;
const ARGUMENT_SIDE = /\b(?:invalid|must be|must not|required|missing|not allowed|unknown (?:parameter|field|argument|value)|expected|validation|malformed|format|out of range|not a valid|unsupported value|HTTP 400|HTTP 422|\b400\b|\b422\b)/iu;
const NOTHING_FOUND = /\b(?:returned nothing|no results?|nothing found|not found|no (?:flights?|matches|data|records|items))\b/iu;
const LOOKUP_NAME = /(?:resolve|lookup|look_up|find|geocod|autocomplete|suggest|geograph|destination_id|_ids?$|search_(?:places|locations|airports|cities))/iu;

type Schema = { properties?: Record<string, any>; required?: string[] };

// ── Codes, IDs and the tools that look them up ─────────────────────────────
// Seen in Langfuse traces of Qwen3 8B on lastminute.com, December 17, 2026:
// airport codes guessed from memory (TXL and CTN for Turin and Catania, CAT,
// "Turin", a region ID), and after a failure the wrong lookup tool
// (resolve_destination_id, which returns hotel destination IDs, instead of
// resolve_geography, which returns airports).

const CODE_WORDS = /\b(?:IATA|ICAO|codes?|ids?|identifiers?)\b/iu;
const STRONG_LOOKUP_NAME = /(?:resolve|lookup|look_up|geocod|autocomplete|suggest)/iu;

const mentions = (text: string, param: string) => new RegExp(`(?<![\\w])${param}(?![\\w])`, "u").test(text);

/** What a tool says about some of its parameters: their schema descriptions and the lines of its description that name them. */
export function parameterContext(description: string, schema: Schema | undefined, params: readonly string[]): string {
  const parts = params.map((p) => String(schema?.properties?.[p]?.description ?? ""));
  for (const line of description.split("\n")) if (params.some((p) => mentions(line, p))) parts.push(line);
  return parts.filter(Boolean).join("\n");
}

/** Required parameters the tool describes as codes or IDs ("departure / arrival: IATA city or airport code"). */
export function codeParameters(description: string, schema: Schema | undefined): string[] {
  return (schema?.required ?? []).filter((p) => CODE_WORDS.test(parameterContext(description, schema, [p])));
}

const contentWords = (text: string) =>
  new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((w) => w.replace(/(?:ies)$/u, "y").replace(/s$/u, "")));

/**
 * Lookup tools, best first for what `context` says the values are: words
 * shared with each tool's summary ("airport", "code" for resolve_geography;
 * only "city" for resolve_destination_id), and a point for a name that says
 * it resolves or looks up (not "find_destinations", a search).
 */
export function rankLookupTools(candidates: readonly string[], context: string, descriptions: Readonly<Record<string, string>>): string[] {
  const score = (name: string) => sharedWords(name, context, descriptions) + (STRONG_LOOKUP_NAME.test(name.split("__").at(-1) ?? name) ? 1 : 0);
  return candidates.map((name, i) => ({ name, i, s: score(name) }))
    .sort((a, b) => b.s - a.s || a.i - b.i).map((c) => c.name);
}

/** Words a lookup tool's summary shares with what `context` says about the values. */
export function sharedWords(name: string, context: string, descriptions: Readonly<Record<string, string>>): number {
  const wanted = contentWords(context);
  let shared = 0;
  for (const w of contentWords((descriptions[name] ?? "").slice(0, 400))) if (wanted.has(w)) shared++;
  return shared;
}

/**
 * The lookup tool that gives values for some of a tool's parameters, if one
 * clearly does. A parameter whose description names a lookup tool
 * ("Numeric destination ID from resolve_destination_id") uses that one. One
 * that names only other tools ("The cart ID returned by create_cart") takes
 * its value from an earlier result, so nothing is looked up. One that names
 * no tool must say it's a code ("IATA city or airport code"), and the best
 * ranked lookup must share at least two words with that and more than the
 * next: resolve_geography shares three with search_flights' departure,
 * resolve_destination_id two.
 */
export const LOOKUP_MIN_SHARED_WORDS = 2;
const EXPLICIT_CODE = /\b(?:IATA|ICAO|codes?)\b/iu;
export function lookupToolForParams(
  tool: { name: string; description: string; schema?: Schema },
  params: readonly string[],
  siblings: readonly string[],
  descriptions: Readonly<Record<string, string>>
): string | null {
  const lookups = lookupToolsAmong(siblings, tool.name);
  if (!lookups.length) return null;
  const others = siblings.filter((n) => n !== tool.name);
  for (const param of params) {
    const context = parameterContext(tool.description, tool.schema, [param]);
    const named = others.filter((n) => mentions(context, n.split("__").at(-1) ?? n));
    if (named.length) {
      const lookup = named.find((n) => lookups.includes(n));
      if (lookup) return lookup;
      continue;
    }
    if (!EXPLICIT_CODE.test(context)) continue;
    const [best, next] = rankLookupTools(lookups, context, descriptions);
    const bestShared = sharedWords(best, context, descriptions);
    if (bestShared >= LOOKUP_MIN_SHARED_WORDS && (!next || bestShared > sharedWords(next, context, descriptions))) return best;
  }
  return null;
}

/** The server's lookup tools, by full name (see LOOKUP_NAME). */
export function lookupToolsAmong(siblings: readonly string[], except: string): string[] {
  return siblings.filter((n) => n !== except && LOOKUP_NAME.test(n.split("__").at(-1) ?? n));
}

function typeOf(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/** What the arguments get wrong by the tool's own schema. */
export function schemaProblems(args: Record<string, unknown>, schema: Schema | undefined): string[] {
  if (!schema?.properties) return [];
  const problems: string[] = [];
  for (const name of schema.required ?? []) {
    if (args[name] === undefined || args[name] === "") problems.push(`${name}: required but missing`);
  }
  for (const [name, value] of Object.entries(args)) {
    const spec = schema.properties[name];
    if (!spec) {
      problems.push(`${name}: not a parameter of this tool`);
      continue;
    }
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
      problems.push(`${name}: ${JSON.stringify(value)} isn't one of ${spec.enum.map((v: unknown) => JSON.stringify(v)).join(", ")}`);
      continue;
    }
    const expected = spec.type;
    const actual = typeOf(value);
    const fits = !expected || (Array.isArray(expected) ? expected : [expected]).some((t: string) =>
      t === actual || (t === "number" && actual === "integer"));
    if (!fits) problems.push(`${name}: expected ${expected}, got ${actual}`);
  }
  return problems;
}

/** Short exact values a model tends to guess: codes and IDs ("TUR", "LHR", "A12", "REG-9681"). */
function codeLikeArguments(args: Record<string, unknown>): string[] {
  return Object.entries(args)
    .filter(([, value]) => typeof value === "string" && /^[A-Z0-9](?:[A-Z0-9-]{1,10}[A-Z0-9])?$/.test(value) && /[A-Z]/.test(value))
    .map(([name, value]) => `${name}: is "${value}" the right code?`);
}

const CODE_VALUE = /^[A-Z0-9]{2,6}$/;

function parsed(text: string): unknown {
  try {
    let value: unknown = JSON.parse(text);
    // MCP results often wrap the tool's JSON in a string: {"result": "{...}"}.
    for (let i = 0; i < 2 && value && typeof value === "object" && typeof (value as any).result === "string"; i++) {
      value = JSON.parse((value as any).result);
    }
    return value;
  } catch {
    return null;
  }
}

/**
 * An argument that is an earlier lookup result's own ID, where that result
 * also lists codes: Qwen3 8B passed resolve_geography's "REG-9681" (the
 * Catania region) as search_flights' arrival instead of one of the airports
 * next to it, ["CIY", "CTA"] (agent suite, December 18, 2026).
 */
export function idsUsedForCodes(
  args: Record<string, unknown>,
  earlier: readonly { tool: string; result: string }[]
): { param: string; value: string; tool: string; field: string; codes: string[]; name?: string }[] {
  const found: ReturnType<typeof idsUsedForCodes> = [];
  for (const [param, value] of Object.entries(args)) {
    if (typeof value !== "string" || CODE_VALUE.test(value)) continue;
    for (const { tool, result } of earlier) {
      const walk = (node: unknown): boolean => {
        if (Array.isArray(node)) return node.some(walk);
        if (!node || typeof node !== "object") return false;
        const entries = Object.entries(node as Record<string, unknown>);
        if (entries.some(([, v]) => v === value)) {
          for (const [field, v] of entries) {
            const codes = Array.isArray(v) ? v.filter((c): c is string => typeof c === "string" && CODE_VALUE.test(c)) : [];
            if (codes.length && codes.length === (v as unknown[]).length) {
              const name = (node as any).name;
              found.push({ param, value, tool, field, codes, ...(typeof name === "string" && { name }) });
              return true;
            }
          }
        }
        return entries.some(([, v]) => walk(v));
      };
      if (walk(parsed(result))) break;
    }
  }
  return found;
}

export function diagnoseToolFailure(input: {
  name: string;
  args: Record<string, unknown>;
  /** The failed result as text. */
  error: string;
  schema?: Schema;
  /** Other tools of the same server or group, by full name. */
  siblings?: string[];
  /** Every extension tool in the catalog, by full name. */
  catalog?: string[];
  /** Descriptions of the failed tool and its siblings, by full name: to rank the lookup tools. */
  descriptions?: Record<string, string>;
  /** Successful results from earlier in the turn, to spot an ID passed where its codes belong. */
  earlierResults?: { tool: string; result: string }[];
}): FailureDiagnosis {
  const { args, error } = input;
  const idsForCodes = idsUsedForCodes(args, input.earlierResults ?? []);
  if (idsForCodes.length) {
    return {
      cause: "arguments",
      check: idsForCodes.map((m) =>
        `${m.param}: "${m.value}" is the ID of ${m.name ? `"${m.name}"` : "a place"} from ${m.tool}; its "${m.field}" gives the codes: ${m.codes.join(", ")}`),
      advice: "Call the tool again with one of those codes for each parameter listed (try each if there are several), not the ID. Don't ask the user to choose.",
    };
  }
  // A tool's name given as a value: seen with Qwen3 8B, which called
  // search_documents with documents: ["microchip__search_product_compliance_info"]
  // instead of loading that tool and calling it.
  const values = Object.values(args).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === "string");
  const misusedTools = (input.catalog ?? []).filter((tool) => tool !== input.name &&
    values.some((v) => v === tool || v === tool.split("__").at(-1)));
  if (misusedTools.length) {
    return {
      cause: "arguments",
      check: misusedTools.map((tool) => `${tool} is a tool, not a value for ${input.name}`),
      misusedTools,
      advice: `Call ${misusedTools.join(" or ")} directly instead of passing ${misusedTools.length === 1 ? "its name" : "their names"} to ${input.name}.`,
    };
  }
  const problems = schemaProblems(args, input.schema);
  const named = Object.keys(args).filter((name) => new RegExp(`(?<![\\w])${name}(?![\\w])`, "u").test(error));
  const suspects = [...new Set([...problems.map((p) => p.split(":")[0]), ...named,
    ...Object.keys(args).filter((n) => codeLikeArguments({ [n]: args[n] }).length > 0)])];
  const ownDescription = input.descriptions?.[input.name] ?? "";
  const ranked = rankLookupTools(
    lookupToolsAmong(input.siblings ?? [], input.name),
    suspects.length ? parameterContext(ownDescription, input.schema, suspects) : ownDescription.slice(0, 400),
    input.descriptions ?? {}
  );
  const confirmWith = suspects.length
    ? lookupToolForParams({ name: input.name, description: ownDescription, schema: input.schema }, suspects, input.siblings ?? [], input.descriptions ?? {})
    : null;
  const lookupTools = confirmWith ? [confirmWith, ...ranked.filter((n) => n !== confirmWith)] : ranked;
  const withLookups = (d: FailureDiagnosis): FailureDiagnosis =>
    (lookupTools.length ? { ...d, lookupTools, ...(confirmWith && { confirmWith }) } : d);

  if (problems.length || (ARGUMENT_SIDE.test(error) && named.length)) {
    return withLookups({
      cause: "arguments",
      check: [...problems, ...named.filter((n) => !problems.some((p) => p.startsWith(`${n}:`))).map((n) => `${n}: named in the error`)],
      advice: "The arguments are probably wrong. Fix the ones listed, rereading the tool's parameter descriptions, and call it once more. Don't repeat the same call.",
    });
  }
  if (TOOL_SIDE.test(error) && !ARGUMENT_SIDE.test(error)) {
    return {
      cause: "tool",
      advice: "The tool failed on its side, not because of the arguments. Try it once more at most; if it fails again, answer from other sources and tell the user this tool is unavailable right now.",
    };
  }
  const codes = codeLikeArguments(args);
  return withLookups({
    cause: "unclear",
    ...(codes.length && { check: codes }),
    advice: [
      NOTHING_FOUND.test(error)
        ? "This can mean there really is nothing, or that an argument is wrong (a code, an ID, a date)."
        : "It isn't clear whether the arguments or the tool caused this.",
      codes.length ? "Check the values listed first." : "Check the arguments against the tool's parameter descriptions.",
      lookupTools.length ? "The listed lookup tools can confirm codes and IDs (load them with load_tools if needed)." : "",
      "Only tell the user nothing exists once the arguments are confirmed right.",
    ].filter(Boolean).join(" "),
  });
}
