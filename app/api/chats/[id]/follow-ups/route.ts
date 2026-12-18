import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, lt } from "drizzle-orm";
import { getDb, chatMessagesTable } from "@/db";
import { getSettings } from "@/lib/rag/settings";
import { generateFollowUps } from "@/lib/rag/follow-ups";
import { withActivity } from "@/lib/energy/context";
import { describeError } from "@/lib/db-errors";
import { readJson } from "@/lib/http/read-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Writes (once) and returns the suggested follow-up questions for an
 * answer. Asked for by the chat after the answer has finished streaming.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const body = await readJson(req);
    if (body instanceof Response) return body;
    const messageId = body?.messageId;
    const id = Number(messageId);
    if (!Number.isInteger(id)) return NextResponse.json({ error: "messageId is required" }, { status: 400 });

    const settings = await getSettings();
    if (!settings.followUps) return NextResponse.json({ followUps: [] });

    const db = getDb();
    const [answer] = await db
      .select()
      .from(chatMessagesTable)
      .where(and(eq(chatMessagesTable.id, id), eq(chatMessagesTable.chatId, params.id)));
    if (!answer || answer.role !== "assistant") return NextResponse.json({ error: "Answer not found" }, { status: 404 });
    if (answer.followUps) return NextResponse.json({ followUps: answer.followUps });

    const [question] = await db
      .select({ content: chatMessagesTable.content })
      .from(chatMessagesTable)
      .where(
        and(
          eq(chatMessagesTable.chatId, params.id),
          eq(chatMessagesTable.role, "user"),
          eq(chatMessagesTable.isActiveVersion, true),
          lt(chatMessagesTable.createdAt, answer.createdAt)
        )
      )
      .orderBy(desc(chatMessagesTable.createdAt))
      .limit(1);
    if (!question || !answer.content.trim()) return NextResponse.json({ followUps: [] });

    const sources = (answer.sources as { documentName?: string }[] | null) ?? [];
    const followUps = await withActivity("follow_ups", () => generateFollowUps(
      {
        question: question.content,
        answer: answer.content,
        documents: sources.map((s) => s.documentName ?? "").filter(Boolean),
      },
      settings,
      req.signal
    ));
    await db.update(chatMessagesTable).set({ followUps }).where(eq(chatMessagesTable.id, id));
    return NextResponse.json({ followUps });
  } catch (err) {
    return NextResponse.json({ error: describeError(err) }, { status: 500 });
  }
}
