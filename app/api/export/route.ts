import { NextResponse } from "next/server";
import { exportAllData } from "@/lib/rag/export-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// ?files=0 leaves out the original files (smaller export: documents then
// open as text only after a restore).
export async function GET(req: Request) {
  try {
    const includeFiles = new URL(req.url).searchParams.get("files") !== "0";
    const bundle = await exportAllData({ includeFiles });
    const json = JSON.stringify(bundle, null, 2);
    const filename = `reading-room-export-${new Date().toISOString().slice(0, 10)}.json`;

    return new NextResponse(json, {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message ?? "Failed to export data" },
      { status: 500 }
    );
  }
}
