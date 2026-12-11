import { localModelProblem } from "@/lib/rag/local-health";
import { pendingImageCount } from "@/lib/rag/document-images";
import { getSettings } from "@/lib/rag/settings";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { STALE_LOCK_MINUTES } from "@/lib/jobs/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type BackgroundWork = {
  groups: {
    type: string;
    /** Waiting or running. */
    pending: number;
    /** The job being worked on right now, if any. */
    current: { documentName: string; startedAt: string } | null;
    /** Queued jobs held back because the model server isn't answering. */
    waitingForModel: number;
  }[];
  /** Jobs that gave up in the last 24 hours. */
  failedRecently: number;
  /** The local model isn't answering (lib/rag/local-health.ts). */
  localModel: { message: string } | null;
  /** Document images waiting for the local vision model (described while the app is idle). */
  imagesPending: number;
};

// The jobs table stores UTC times without a zone: the driver may hand them
// back as a Date or as a string.
function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`).toISOString();
}

/** What the background worker is doing: shown in the top bar. */
export async function GET() {
  try {
    const db = getDb();
    const rows = (await db.execute(sql`
      select j.type,
             count(*)::int as pending,
             count(*) filter (where j.status = 'queued' and j.last_error like 'Model unavailable%')::int as waiting_for_model,
             (array_agg(d.name order by j.locked_at desc)
                filter (where j.status = 'running' and j.locked_at > now() - make_interval(mins => ${STALE_LOCK_MINUTES}))
             )[1] as current_name,
             max(j.locked_at) filter (where j.status = 'running'
                and j.locked_at > now() - make_interval(mins => ${STALE_LOCK_MINUTES})) as current_since
      from jobs j
      left join documents d on d.id = j.document_id
      where j.status in ('queued', 'running')
      group by j.type
      order by j.type
    `)) as unknown as any[];
    const [failed] = (await db.execute(sql`
      select count(*)::int as n from jobs where status = 'failed' and updated_at > now() - interval '1 day'
    `)) as unknown as { n: number }[];

    const body: BackgroundWork = {
      groups: rows.map((r) => ({
        type: r.type,
        pending: r.pending,
        current: r.current_name
          ? { documentName: r.current_name, startedAt: toIso(r.current_since) }
          : null,
        waitingForModel: r.waiting_for_model,
      })),
      failedRecently: failed?.n ?? 0,
      localModel: await localModelProblem(await getSettings()).catch(() => null),
      imagesPending: await pendingImageCount().catch(() => 0),
    };
    return NextResponse.json(body);
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Failed to read the job queue" }, { status: 500 });
  }
}
