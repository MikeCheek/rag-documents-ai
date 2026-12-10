import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, documentsTable } from "@/db";
import {
  dismissDailyExtract,
  getTimeZone,
  localClock,
  prepareDailyExtract,
  readDailyExtract,
  saveTimeZone,
  validTimeZone,
} from "@/lib/daily/extract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The day in the browser's zone (remembered for the worker), else the saved one. */
async function today(tzParam: string | null): Promise<string> {
  const tz = validTimeZone(tzParam);
  const saved = await getTimeZone();
  if (tz && tz !== saved) await saveTimeZone(tz);
  return localClock(tz ?? saved).day;
}

/**
 * GET ?tz=Europe/Rome — today's extract, or { extract: null, status }.
 * Opening the app before the morning preparation starts it, in the
 * background: the card appears on a later visit, or after polling.
 */
export async function GET(req: Request) {
  const day = await today(new URL(req.url).searchParams.get("tz"));
  const result = await readDailyExtract(day);
  if (result.status === "none") {
    const [doc] = await getDb()
      .select({ id: documentsTable.id })
      .from(documentsTable)
      .where(eq(documentsTable.status, "ready"))
      .limit(1);
    if (doc) {
      void prepareDailyExtract(day);
      return NextResponse.json({ extract: null, status: "pending" });
    }
  }
  return NextResponse.json(result);
}

/** POST { day } — hides that day's card. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { day?: unknown } | null;
  if (typeof body?.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.day)) {
    return NextResponse.json({ error: "A day (YYYY-MM-DD) is required." }, { status: 400 });
  }
  await dismissDailyExtract(body.day);
  return NextResponse.json({ ok: true });
}
