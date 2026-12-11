"use client";

// Turning phone notifications on for this device (lib/notify/push.ts).
// Needs the installed app opened over HTTPS (or localhost): browsers only
// allow push on secure pages.

import { useEffect, useState } from "react";
import { Bell, BellOff, Send } from "lucide-react";
import { cn } from "@/lib/utils";

function keyBytes(base64Url: string): Uint8Array {
  const base64 = (base64Url + "=".repeat((4 - (base64Url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Linux";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : "Safari";
  return `${browser} on ${os}`;
}

export function NotificationSettings({
  notifyDocuments,
  notifyDaily,
  notifyHour,
  onSave,
}: {
  notifyDocuments: boolean;
  notifyDaily: boolean;
  notifyHour: number;
  onSave: (patch: { notifyDocuments?: boolean; notifyDaily?: boolean; notifyHour?: number }) => void;
}) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [devices, setDevices] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const ok = "serviceWorker" in navigator && "PushManager" in window && window.isSecureContext;
    setSupported(ok);
    fetch("/api/notifications")
      .then((r) => r.json())
      .then((j) => setDevices(j.devices ?? 0))
      .catch(() => {});
    if (!ok) return;
    navigator.serviceWorker
      .getRegistration("/")
      .then((reg) => reg?.pushManager.getSubscription())
      .then((sub) => setSubscription(sub ?? null))
      .catch(() => {});
  }, []);

  async function turnOn() {
    setBusy(true);
    setNote(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error("Notifications are blocked for this site. Allow them in the browser's site settings, then try again.");
      }
      const { publicKey } = await (await fetch("/api/notifications")).json();
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) as BufferSource }));
      const res = await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "subscribe", subscription: sub.toJSON(), device: deviceLabel() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Couldn't turn notifications on.");
      setSubscription(sub);
      setDevices(json.devices);
      setNote("On for this device. Send a test to check.");
    } catch (err: any) {
      setNote(err?.message ?? "Couldn't turn notifications on.");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    if (!subscription) return;
    setBusy(true);
    try {
      await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unsubscribe", endpoint: subscription.endpoint }),
      })
        .then((r) => r.json())
        .then((j) => setDevices(j.devices ?? null));
      await subscription.unsubscribe();
      setSubscription(null);
      setNote("Off for this device.");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    try {
      const j = await (await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test" }) })).json();
      setNote(j.sent > 0 ? `Sent to ${j.sent} device${j.sent === 1 ? "" : "s"}.` : "Nothing was sent: no device could be reached.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 text-xs">
      {supported === false ? (
        <p className="text-paper-400 leading-relaxed">
          This browser can&apos;t receive notifications here. On your phone, open the app over its HTTPS address
          (Tailscale) and install it to the home screen, then turn them on from there.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || supported === null}
            onClick={subscription ? turnOff : turnOn}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 transition-colors disabled:opacity-50",
              subscription ? "border-ink-600 text-paper-300 hover:border-rust-500/60" : "border-brass-400/60 text-brass-300 hover:bg-brass-400/10"
            )}
          >
            {subscription ? <BellOff size={13} /> : <Bell size={13} />}
            {subscription ? "Turn off on this device" : "Turn on for this device"}
          </button>
          {subscription && (
            <button
              type="button"
              disabled={busy}
              onClick={test}
              className="inline-flex items-center gap-1.5 rounded-lg border border-ink-600 px-3 py-1.5 text-paper-300 hover:border-brass-400/60 disabled:opacity-50"
            >
              <Send size={13} /> Send a test
            </button>
          )}
        </div>
      )}
      {note && <p className="text-paper-300">{note}</p>}
      {devices !== null && <p className="text-paper-400">{devices === 1 ? "1 device" : `${devices} devices`} subscribed.</p>}

      <label className="flex items-center gap-2 text-paper-300">
        <input type="checkbox" checked={notifyDocuments} onChange={(e) => onSave({ notifyDocuments: e.target.checked })} />
        When a document you added is ready on the Shelf (or couldn&apos;t be added)
      </label>
      <label className="flex items-center gap-2 text-paper-300 flex-wrap">
        <input type="checkbox" checked={notifyDaily} onChange={(e) => onSave({ notifyDaily: e.target.checked })} />
        Today&apos;s extract and the review cards due, from
        <select
          value={notifyHour}
          disabled={!notifyDaily}
          onChange={(e) => onSave({ notifyHour: Number(e.target.value) })}
          className="rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 text-paper-200"
        >
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {String(h).padStart(2, "0")}:00
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
