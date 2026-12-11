"use client";

import { useEffect, useState } from "react";

/** Who's signed in, when sign-in is enabled (APP_PASSWORD); else null. */
export function useSession() {
  const [username, setUsername] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/auth/session")
      .then((r) => r.json())
      .then((s: { enabled: boolean; username: string | null }) => setUsername(s.enabled ? s.username : null))
      .catch(() => {});
  }, []);
  return username;
}

export async function signOut() {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  window.location.assign("/login");
}
