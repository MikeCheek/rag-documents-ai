import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => { throw new Error("no database in unit tests"); }, chatMessagesTable: {} }));

import { answerApproval, parseApprovalAnswer } from "@/lib/agent/approvals";
import type { AgentStep } from "@/types";

const card = (status: "pending" | "approved" | "declined" = "pending"): AgentStep =>
  ({ type: "approval", id: "a1", name: "shop__add_to_cart", arguments: { id: "p1" }, status });

describe("parseApprovalAnswer", () => {
  it("accepts a step id with approve or decline", () => {
    expect(parseApprovalAnswer({ stepId: "a1", decision: "approve" })).toEqual({ stepId: "a1", decision: "approve" });
    expect(parseApprovalAnswer({ stepId: "a1", decision: "decline" })).toEqual({ stepId: "a1", decision: "decline" });
  });

  it("rejects anything else", () => {
    expect(parseApprovalAnswer(undefined)).toBeNull();
    expect(parseApprovalAnswer({ stepId: "a1", decision: "yes" })).toBeNull();
    expect(parseApprovalAnswer({ stepId: "", decision: "approve" })).toBeNull();
    expect(parseApprovalAnswer({ decision: "approve", name: "shop__add_to_cart" })).toBeNull();
  });
});

describe("answerApproval", () => {
  it("marks a pending card and returns the saved call", () => {
    const steps: AgentStep[] = [{ type: "message", content: "note" }, card()];
    const answered = answerApproval(steps, { stepId: "a1", decision: "approve" });
    expect("error" in answered).toBe(false);
    if ("error" in answered) return;
    expect(answered.step).toMatchObject({ name: "shop__add_to_cart", arguments: { id: "p1" }, status: "approved" });
    expect(answered.steps[1]).toMatchObject({ status: "approved" });
    expect(steps[1]).toMatchObject({ status: "pending" });
  });

  it("refuses a card that was answered already or isn't there", () => {
    expect(answerApproval([card("declined")], { stepId: "a1", decision: "approve" })).toEqual({ error: "That action was already declined." });
    expect("error" in answerApproval([card()], { stepId: "other", decision: "approve" })).toBe(true);
    expect("error" in answerApproval(null, { stepId: "a1", decision: "approve" })).toBe(true);
  });
});
