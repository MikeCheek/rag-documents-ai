import { NextRequest, NextResponse } from "next/server";
import {
  notifyAll,
  removeSubscription,
  saveSubscription,
  subscriptionCount,
  validSubscription,
  vapidKeys,
} from "@/lib/notify/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The server's public key (for subscribing) and how many devices are subscribed. */
export async function GET() {
  const { publicKey } = await vapidKeys();
  return NextResponse.json({ publicKey, devices: await subscriptionCount() });
}

/**
 * { action: "subscribe", subscription, device? } | { action: "unsubscribe", endpoint }
 * | { action: "test" }
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (body?.action === "subscribe") {
    const sub = validSubscription(body.subscription);
    if (!sub) return NextResponse.json({ error: "Not a valid push subscription." }, { status: 400 });
    const device = typeof body.device === "string" ? body.device.slice(0, 120) : null;
    await saveSubscription(sub, device);
    return NextResponse.json({ devices: await subscriptionCount() });
  }
  if (body?.action === "unsubscribe") {
    if (typeof body.endpoint !== "string") return NextResponse.json({ error: "endpoint is required" }, { status: 400 });
    await removeSubscription(body.endpoint);
    return NextResponse.json({ devices: await subscriptionCount() });
  }
  if (body?.action === "test") {
    const result = await notifyAll({
      title: "Reading Room",
      body: "Notifications work on this device.",
      url: "/settings",
      tag: "test",
    });
    return NextResponse.json(result);
  }
  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
