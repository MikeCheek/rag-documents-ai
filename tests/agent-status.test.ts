import { describe, expect, it } from "vitest";
import { activitySummary, agentStatus, prettyToolName, timelineSegments } from "@/lib/agent-status";
import type { AgentStep } from "@/types";

const call = (name: string, id = name): AgentStep => ({ type: "tool_call", id, name, arguments: {} });
const result = (name: string, success = true): AgentStep => ({ type: "tool_result", id: name, name, result: "", success, durationMs: 1 });

describe("agentStatus", () => {
  it("says what a built-in tool is doing", () => {
    expect(agentStatus("calling_tool", "web_search").hint).toBe("Searching the web");
    expect(agentStatus("calling_tool", "search_documents").hint).toBe("Leafing through the Shelf");
  });

  it("names the MCP server and the tool", () => {
    expect(agentStatus("calling_tool", "lastminute-com__search_flights").hint).toBe("Asking lastminute-com: search flights");
  });

  it("keeps waits plain, without playful verbs", () => {
    const wait = agentStatus("rate_limited", "waiting 12s for OpenRouter's rate limit");
    expect(wait.tone).toBe("wait");
    expect(wait.words).toEqual([]);
    expect(wait.hint).toBe("Waiting 12s for OpenRouter's rate limit");
  });

  it("has verbs for reasoning and an unknown stage", () => {
    expect(agentStatus("reasoning").words.length).toBeGreaterThan(2);
    expect(agentStatus(undefined).words.length).toBeGreaterThan(0);
  });
});

describe("prettyToolName", () => {
  it("splits server and tool", () => {
    expect(prettyToolName("travel__get_flight_fares")).toEqual({ server: "travel", tool: "get flight fares" });
    expect(prettyToolName("web_search")).toEqual({ server: undefined, tool: "web search" });
  });
});

describe("activitySummary", () => {
  it("lists the tools used and failures", () => {
    const steps = [call("travel__search_flights", "1"), result("travel__search_flights", false), call("travel__resolve_geography", "2"), call("travel__search_flights", "3")];
    expect(activitySummary(steps)).toBe("Used search flights and resolve geography · 3 calls · 1 failed");
  });

  it("shortens a long list", () => {
    expect(activitySummary([call("a"), call("b"), call("c"), call("d")])).toBe("Used a, b and 2 more");
  });

  it("describes rounds without tools", () => {
    expect(activitySummary([{ type: "reasoning", content: "hmm" }])).toBe("Thought it through");
    expect(activitySummary([{ type: "message", content: "note" }])).toBe("1 note");
  });
});

describe("timelineSegments", () => {
  it("puts the model's words between runs of activity", () => {
    const steps: AgentStep[] = [
      { type: "message", content: "Checked the Shelf first." },
      { type: "reasoning", content: "thinking" },
      { type: "message", content: "Let me search flights.", byModel: true },
      call("search"),
      result("search"),
      { type: "message", content: "Now the fares.", byModel: true },
      call("fares"),
    ];
    const segments = timelineSegments(steps);
    expect(segments.map((s) => s.kind)).toEqual(["activity", "text", "activity", "text", "activity"]);
    expect(segments[0]).toMatchObject({ kind: "activity", steps: [{ type: "message" }, { type: "reasoning" }] });
    expect(segments[1]).toEqual({ kind: "text", content: "Let me search flights." });
  });

  it("keeps older saved messages, without byModel, as activity", () => {
    const segments = timelineSegments([{ type: "message", content: "old preamble" }, call("x")]);
    expect(segments).toHaveLength(1);
  });
});
