// Answers to approval cards. A tool that changes something (a cart, a
// booking) is held by the agent loop and saved as an "approval" step on
// the answer; the user's Approve or Decline arrives with the next message.
// Only a pending card on the chat's latest answer can be answered, and an
// approved call is made with the arguments saved on the card, not with
// anything the client sends.

import { and, desc, eq } from "drizzle-orm";
import { chatMessagesTable, getDb } from "@/db";
import type { AgentStep } from "@/types";

export type ApprovalAnswer = { stepId: string; decision: "approve" | "decline" };

/** The approval answer in a chat request body, or null when there is none or it's malformed. */
export function parseApprovalAnswer(value: unknown): ApprovalAnswer | null {
  if (!value || typeof value !== "object") return null;
  const { stepId, decision } = value as Record<string, unknown>;
  if (typeof stepId !== "string" || !stepId || stepId.length > 200) return null;
  if (decision !== "approve" && decision !== "decline") return null;
  return { stepId, decision };
}

type ApprovalStep = Extract<AgentStep, { type: "approval" }>;

/** The steps with the card answered, or an error when it can't be (exported for tests). */
export function answerApproval(
  steps: AgentStep[] | null | undefined,
  answer: ApprovalAnswer
): { steps: AgentStep[]; step: ApprovalStep } | { error: string } {
  const step = steps?.find((s): s is ApprovalStep => s.type === "approval" && s.id === answer.stepId);
  if (!steps || !step) return { error: "That action isn't waiting for approval on the latest answer any more." };
  if (step.status !== "pending") return { error: `That action was already ${step.status}.` };
  const status = answer.decision === "approve" ? "approved" : "declined";
  return {
    step: { ...step, status },
    steps: steps.map((s) => (s === step ? { ...s, status } : s)),
  };
}

/**
 * Records the user's answer on the chat's latest answer. Returns the call to
 * make when approved, nothing when declined, or an error to show.
 */
export async function recordApproval(
  chatId: string,
  answer: ApprovalAnswer
): Promise<{ call?: { name: string; arguments: Record<string, unknown> } } | { error: string }> {
  const db = getDb();
  const [latest] = await db
    .select({ id: chatMessagesTable.id, agentSteps: chatMessagesTable.agentSteps })
    .from(chatMessagesTable)
    .where(and(eq(chatMessagesTable.chatId, chatId), eq(chatMessagesTable.role, "assistant"), eq(chatMessagesTable.isActiveVersion, true)))
    .orderBy(desc(chatMessagesTable.createdAt), desc(chatMessagesTable.id))
    .limit(1);
  if (!latest) return { error: "That action isn't waiting for approval on the latest answer any more." };
  const answered = answerApproval(latest.agentSteps as AgentStep[] | null, answer);
  if ("error" in answered) return answered;
  await db.update(chatMessagesTable).set({ agentSteps: answered.steps }).where(eq(chatMessagesTable.id, latest.id));
  return answer.decision === "approve"
    ? { call: { name: answered.step.name, arguments: answered.step.arguments } }
    : {};
}
