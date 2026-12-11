"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ChatSummary } from "@/types";

/**
 * The chat list and its actions (pin, rename, delete), saved through the
 * API. Used by the chat page's sidebar and by the phone menu on the other
 * pages; each keeps its own copy and reloads it from the server.
 */
export function useChats(activeChatId: string | null) {
  const router = useRouter();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);

  const loadChats = useCallback(async () => {
    try {
      const res = await fetch("/api/chats");
      const json = await res.json();
      setChats(json.chats ?? []);
    } catch {
      // best-effort
    } finally {
      setChatsLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadChats();
  }, [loadChats]);

  const openChat = useCallback(
    (id: string | null) => router.push(id ? `/chat/${encodeURIComponent(id)}` : "/"),
    [router]
  );

  async function patch(id: string, body: Record<string, unknown>) {
    await fetch(`/api/chats/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {});
  }

  async function pinChat(id: string, pinned: boolean) {
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, pinned } : c)));
    await patch(id, { pinned });
    loadChats();
  }

  async function renameChat(id: string, title: string) {
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)));
    await patch(id, { title });
  }

  async function deleteChat(id: string) {
    setChats((prev) => prev.filter((c) => c.id !== id));
    if (activeChatId === id) openChat(null);
    await fetch(`/api/chats/${id}`, { method: "DELETE" }).catch(() => {});
  }

  return { chats, chatsLoaded, setChats, loadChats, openChat, pinChat, renameChat, deleteChat };
}
