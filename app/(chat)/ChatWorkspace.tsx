"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import type { ChatSummary, DocumentRecord } from "@/types";
import { Sidebar } from "@/components/Sidebar";
import { ChatView } from "@/components/ChatView";
import { ChatList } from "@/components/ChatList";
import { NavDrawer } from "@/components/MobileNav";
import { useChats } from "@/components/useChats";
import { chatIdFromPath } from "@/lib/chat-url";

export { chatIdFromPath };

/**
 * The chat page: sidebar + conversation. Rendered by the (chat) layout, so
 * it stays mounted when moving between "/" and "/chat/<id>" — switching
 * chats swaps the conversation without reloading the sidebar. On phones
 * the sidebar's chat list moves into the menu drawer (components/MobileNav).
 *
 * The URL is the source of truth for which chat is open: refreshing keeps
 * it, back/forward moves between chats, and a link opens it directly.
 */
export function ChatWorkspace() {
  const pathname = usePathname();
  const activeChatId = chatIdFromPath(pathname);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const { chats, chatsLoaded, setChats, loadChats, openChat, pinChat, renameChat, deleteChat } = useChats(activeChatId);

  useEffect(() => {
    fetch("/api/documents")
      .then((res) => res.json())
      .then((data) => setDocuments(data.documents ?? []))
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  // The tab title follows the open chat.
  const activeTitle = chats.find((c) => c.id === activeChatId)?.title;
  useEffect(() => {
    document.title = activeTitle ? `${activeTitle} · Reading Room` : "Reading Room";
  }, [activeTitle]);

  function handleChatCreated(chat: ChatSummary) {
    setChats((prev) => [chat, ...prev.filter((c) => c.id !== chat.id)]);
    // The first message of a new chat is still streaming in: swap the URL
    // in place (no navigation, no reload) so the answer isn't interrupted,
    // and "/" doesn't stay in history as a dead end.
    window.history.replaceState(null, "", `/chat/${encodeURIComponent(chat.id)}`);
  }

  if (!loaded) {
    return <div className="h-full w-full bg-ink-900" />;
  }

  return (
    <main className="h-full w-full flex overflow-hidden">
      <div className="hidden md:flex h-full">
        <Sidebar
          chats={chats}
          chatsLoading={!chatsLoaded}
          activeChatId={activeChatId}
          onSelectChat={(id) => openChat(id)}
          onNewChat={() => openChat(null)}
          onPinChat={pinChat}
          onRenameChat={renameChat}
          onDeleteChat={deleteChat}
        />
      </div>
      <NavDrawer>
        <ChatList
          chats={chats}
          loading={!chatsLoaded}
          activeChatId={activeChatId}
          onSelect={(id) => openChat(id)}
          onNew={() => openChat(null)}
          onPin={pinChat}
          onRename={renameChat}
          onDelete={deleteChat}
        />
      </NavDrawer>
      <ChatView
        chatId={activeChatId}
        documents={documents}
        onChatCreated={handleChatCreated}
        onChatTouched={loadChats}
        onDocumentAdded={(doc) =>
          setDocuments((prev) => [doc, ...prev.filter((d) => d.id !== doc.id)])
        }
      />
    </main>
  );
}
