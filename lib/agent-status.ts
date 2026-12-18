// What the agent is doing, in words for the chat view: a playful verb that
// changes every few seconds, and a plain hint that says what's actually
// happening ("Searching the web"). Also the one-line summary of a finished
// round of activity ("Used search flights and resolve geography").

import type { AgentStep } from "@/types";

export type AgentStatus = {
  /** Playful verbs, shown one at a time. */
  words: string[];
  /** What's actually happening, in plain words. Empty when the verb says it all. */
  hint: string;
  /** "wait" for rate limits and compaction: shown without the playful verbs. */
  tone?: "wait";
};

const THINKING = ["Pondering", "Mulling it over", "Connecting the dots", "Reading-Rooming", "Weighing the options", "Thinking it through", "Noodling"];
const PLANNING = ["Plotting the next move", "Choosing a path", "Reading-Rooming", "Weighing the options"];
const WRITING = ["Wordsmithing", "Putting it together", "Drafting", "Polishing"];
const LOOKING = ["Rummaging", "Digging in", "Foraging", "Scouting"];

/** Built-in tools: a hint and verbs that fit them. */
const TOOL_HINTS: Record<string, { hint: string; words: string[] }> = {
  search_documents: { hint: "Leafing through the Shelf", words: ["Leafing", "Rummaging through the stacks", "Skimming"] },
  list_documents: { hint: "Looking over the Shelf", words: ["Browsing the stacks", "Taking stock"] },
  find_images: { hint: "Looking for images on the Shelf", words: ["Flipping through", "Squinting at pictures"] },
  calculator: { hint: "Doing the maths", words: ["Crunching numbers", "Counting on fingers"] },
  run_python: { hint: "Running Python in the sandbox", words: ["Crunching numbers", "Tinkering", "Running the numbers"] },
  current_datetime: { hint: "Checking the clock", words: ["Glancing at the clock"] },
  web_search: { hint: "Searching the web", words: ["Scouting", "Foraging", "Casting a net"] },
  fetch_web_page: { hint: "Reading a web page", words: ["Skimming", "Reading closely", "Taking notes"] },
  remember: { hint: "Saving to memory", words: ["Jotting it down", "Making a note"] },
  list_memories: { hint: "Checking memory", words: ["Recollecting", "Jogging the memory"] },
  forget: { hint: "Removing from memory", words: ["Tidying up"] },
  load_tools: { hint: "Picking the right tools", words: ["Opening the toolbox", "Choosing tools"] },
};

/** "lastminute-com__search_flights" → { server: "lastminute-com", tool: "search flights" }. */
export function prettyToolName(name: string): { server?: string; tool: string } {
  const split = name.indexOf("__");
  const server = split > 0 ? name.slice(0, split) : undefined;
  const raw = split > 0 ? name.slice(split + 2) : name;
  return { server, tool: raw.replace(/[_-]+/g, " ").trim() };
}

function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** The status line for the agent's current stage (from the chat stream's "stage" events). */
export function agentStatus(stage: string | undefined, detail?: string): AgentStatus {
  switch (stage) {
    case "rate_limited":
      return { words: [], hint: detail ? capitalize(detail) : "Waiting for the rate limit", tone: "wait" };
    case "compacting":
      return { words: [], hint: "Compacting the conversation", tone: "wait" };
    case "describing":
      return { words: ["Squinting", "Taking a good look"], hint: "Looking at the image" };
    case "reading_files":
      return { words: ["Skimming", "Leafing through"], hint: "Finding the parts of the attached files that matter" };
    case "reasoning":
      return { words: THINKING, hint: "" };
    case "thinking":
      return { words: PLANNING, hint: "" };
    case "generating":
      return { words: WRITING, hint: "Writing" };
    case "reviewing":
      return { words: ["Double-checking", "Proofreading"], hint: "Checking the draft against the sources" };
    case "checking_pdfs":
      return { words: ["Tidying up"], hint: "Checking web results for PDFs" };
    case "deep_research":
      return { words: ["Researching", "Digging deep", "Following leads"], hint: detail ?? "" };
    case "calling_tool": {
      if (!detail) return { words: LOOKING, hint: "Using a tool" };
      const known = TOOL_HINTS[detail];
      if (known) return known;
      const { server, tool } = prettyToolName(detail);
      // An MCP server or custom tool: say who's being asked, and for what.
      return { words: LOOKING, hint: server ? `Asking ${server}: ${tool}` : capitalize(tool) };
    }
    default:
      return { words: THINKING, hint: "" };
  }
}

/** One line for a finished round of activity, for its collapsed header. */
export function activitySummary(steps: AgentStep[]): string {
  const calls = steps.filter((s): s is Extract<AgentStep, { type: "tool_call" }> => s.type === "tool_call");
  const failed = steps.filter((s) => s.type === "tool_result" && !s.success).length;
  const reasoned = steps.some((s) => s.type === "reasoning");
  if (calls.length) {
    const names = [...new Set(calls.filter((c) => c.name !== "load_tools").map((c) => prettyToolName(c.name).tool))];
    const shown = names.slice(0, 2);
    const more = names.length - shown.length;
    let text = names.length
      ? `Used ${shown.join(more ? ", " : " and ")}${more ? ` and ${more} more` : ""}`
      : "Loaded tools";
    if (calls.length > names.length && names.length) text += ` · ${calls.length} calls`;
    if (failed) text += ` · ${failed} failed`;
    return text;
  }
  if (reasoned) return "Thought it through";
  return steps.length === 1 ? "1 note" : `${steps.length} notes`;
}

export type TimelineSegment =
  | { kind: "text"; content: string }
  | { kind: "activity"; steps: AgentStep[] };

/**
 * Splits the steps into the model's own words (shown as part of the answer)
 * and the runs of activity between them (tools, reasoning, the app's notes).
 */
export function timelineSegments(steps: AgentStep[]): TimelineSegment[] {
  const segments: TimelineSegment[] = [];
  for (const step of steps) {
    // Shown as a card under the answer (ApprovalCard), not in the activity.
    if (step.type === "approval") continue;
    if (step.type === "message" && step.byModel) {
      segments.push({ kind: "text", content: step.content });
      continue;
    }
    const last = segments[segments.length - 1];
    if (last?.kind === "activity") last.steps.push(step);
    else segments.push({ kind: "activity", steps: [step] });
  }
  return segments;
}
