import { NextResponse } from "next/server";
import { getSettings } from "@/lib/rag/settings";
import { cloudLimitMessage, cloudVisionState, localVisionUrl } from "@/lib/rag/vision";
import { validTimeZone } from "@/lib/daily/extract";

export const dynamic = "force-dynamic";

/** Whether images go to the cloud vision model right now, or to the slow local one. */
export async function GET(req: Request) {
  const tz = validTimeZone(new URL(req.url).searchParams.get("tz"));
  const settings = await getSettings();
  const [cloud, local] = await Promise.all([cloudVisionState(settings), localVisionUrl(settings)]);
  return NextResponse.json({
    cloud: cloud.ok,
    local: !!local,
    reason: cloud.ok ? null : cloud.reason,
    until: cloud.ok ? null : cloud.until?.toISOString() ?? null,
    message: cloud.ok ? null : cloudLimitMessage(cloud, tz),
  });
}
