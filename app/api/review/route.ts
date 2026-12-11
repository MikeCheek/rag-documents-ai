import { NextResponse } from "next/server";
import { getTimeZone, localClock, validTimeZone } from "@/lib/daily/extract";
import { dueReviewCards, recordReview } from "@/lib/daily/review";
import { describeError } from "@/lib/db-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function today(tzParam: string | null | undefined): Promise<string> {
  return localClock(validTimeZone(tzParam) ?? (await getTimeZone())).day;
}

/** GET ?tz=Europe/Rome — the review cards due today. */
export async function GET(req: Request) {
  try {
    return NextResponse.json(await dueReviewCards(await today(new URL(req.url).searchParams.get("tz"))));
  } catch (err) {
    return NextResponse.json({ error: describeError(err) }, { status: 500 });
  }
}

/** POST { id, result: "got" | "missed", tz } — records a review. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; result?: unknown; tz?: unknown } | null;
  const id = Number(body?.id);
  if (!Number.isInteger(id) || (body?.result !== "got" && body?.result !== "missed")) {
    return NextResponse.json({ error: 'id and result ("got" or "missed") are required.' }, { status: 400 });
  }
  try {
    const dueDay = await recordReview(id, body.result, await today(typeof body.tz === "string" ? body.tz : null));
    if (!dueDay) return NextResponse.json({ error: "Card not found" }, { status: 404 });
    return NextResponse.json({ ok: true, dueDay });
  } catch (err) {
    return NextResponse.json({ error: describeError(err) }, { status: 500 });
  }
}
