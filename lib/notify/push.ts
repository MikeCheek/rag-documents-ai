// Phone notifications with Web Push: the app, installed on a phone and
// opened over HTTPS (Tailscale serve, say), can be notified even when it's
// closed. The browser hands out a subscription (an endpoint at Google's
// push service for Chrome on Android); the server signs each message with
// its own VAPID keys, made on first use and kept in push_keys.
//
// Messages: a document added to the Shelf is ready (or failed), and the
// morning's extract with the review cards due. See lib/notify/events.ts.

import webpush from "web-push";
import { eq } from "drizzle-orm";
import { getDb, pushKeysTable, pushSubscriptionsTable } from "@/db";

export type PushMessage = {
  title: string;
  body: string;
  /** Opened when the notification is tapped. */
  url: string;
  /** A newer notification with the same tag replaces the older one. */
  tag?: string;
};

// Required by the push protocol: a contact for the push service. Not an
// address of the user's.
const SUBJECT = "https://localhost/reading-room";

let keys: { publicKey: string; privateKey: string } | null = null;

export async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (keys) return keys;
  const db = getDb();
  let [row] = await db.select().from(pushKeysTable).where(eq(pushKeysTable.id, 1));
  if (!row) {
    const made = webpush.generateVAPIDKeys();
    await db.insert(pushKeysTable).values({ id: 1, ...made }).onConflictDoNothing();
    [row] = await db.select().from(pushKeysTable).where(eq(pushKeysTable.id, 1));
  }
  keys = { publicKey: row.publicKey, privateKey: row.privateKey };
  return keys;
}

export type BrowserSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export function validSubscription(raw: unknown): BrowserSubscription | null {
  const s = raw as BrowserSubscription;
  if (typeof s?.endpoint !== "string" || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000) return null;
  if (typeof s.keys?.p256dh !== "string" || typeof s.keys?.auth !== "string") return null;
  return s;
}

export async function saveSubscription(sub: BrowserSubscription, device: string | null): Promise<void> {
  await getDb()
    .insert(pushSubscriptionsTable)
    .values({ endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device })
    .onConflictDoUpdate({
      target: pushSubscriptionsTable.endpoint,
      set: { p256dh: sub.keys.p256dh, auth: sub.keys.auth, device },
    });
}

export async function removeSubscription(endpoint: string): Promise<void> {
  await getDb().delete(pushSubscriptionsTable).where(eq(pushSubscriptionsTable.endpoint, endpoint));
}

export async function subscriptionCount(): Promise<number> {
  return (await getDb().select({ e: pushSubscriptionsTable.endpoint }).from(pushSubscriptionsTable)).length;
}

/** Sends to every subscribed device; drops subscriptions the push service says are gone. Never throws. */
export async function notifyAll(message: PushMessage): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  try {
    const subs = await getDb().select().from(pushSubscriptionsTable);
    if (subs.length === 0) return { sent, failed };
    const { publicKey, privateKey } = await vapidKeys();
    const payload = JSON.stringify(message);
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            vapidDetails: { subject: SUBJECT, publicKey, privateKey },
            TTL: 12 * 3600,
            timeout: 15_000,
          });
          sent++;
        } catch (err: any) {
          failed++;
          // 404/410: the device unsubscribed or the app was uninstalled.
          if (err?.statusCode === 404 || err?.statusCode === 410) await removeSubscription(s.endpoint);
          else console.error("Push notification failed:", err?.statusCode ?? "", err?.body ?? err?.message ?? err);
        }
      })
    );
  } catch (err) {
    console.error("Push notifications unavailable:", err);
  }
  return { sent, failed };
}
