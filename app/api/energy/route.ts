import { NextRequest, NextResponse } from "next/server";
import { energyReport } from "@/lib/energy/report";
import { parseAssumptions, saveEnergyAssumptions } from "@/lib/energy/assumptions";
import { readJson } from "@/lib/http/read-json";

export const dynamic = "force-dynamic";

const RANGES = new Set([1, 7, 30, 90, 365]);

/** The energy profile for the Ledger (lib/energy/report.ts). ?days=1|7|30|90|365 */
export async function GET(req: NextRequest) {
  const days = Number(req.nextUrl.searchParams.get("days") ?? 30);
  if (!RANGES.has(days)) return NextResponse.json({ error: "days must be 1, 7, 30, 90 or 365." }, { status: 400 });
  try {
    return NextResponse.json(await energyReport(days));
  } catch (err) {
    console.error("Energy report failed:", err);
    return NextResponse.json({ error: "Couldn't build the energy report." }, { status: 500 });
  }
}

/** Changes the power assumptions (lib/energy/assumptions.ts). */
export async function PATCH(req: NextRequest) {
  const body = await readJson(req);
  if (body instanceof Response) return body;
  try {
    const patch = parseAssumptions(body);
    return NextResponse.json({ assumptions: await saveEnergyAssumptions(patch) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Invalid assumptions." }, { status: 400 });
  }
}
