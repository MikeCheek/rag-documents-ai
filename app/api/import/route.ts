import { NextRequest, NextResponse } from "next/server";
import { importAllData, type ExportBundle } from "@/lib/rag/export-import";
import { readJson } from "@/lib/http/read-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const raw = await readJson(req);
    if (raw instanceof Response) return raw;
    const bundle = raw as ExportBundle;
    const summary = await importAllData(bundle);
    return NextResponse.json({ ok: true, summary });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message ?? "Failed to import data" },
      { status: 400 }
    );
  }
}
