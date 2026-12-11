"use client";

// Phone navigation, after the ChatGPT and Claude apps: a menu button in the
// top bar opens a drawer from the left with the pages, the chat list and
// sign-out. From the md breakpoint up, the top bar and sidebar take over
// and none of this renders.

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, LayoutDashboard, LogOut, MessageSquare, Orbit, SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { isChatPath } from "@/lib/chat-url";
import { ChatList } from "./ChatList";
import { UsageCircles } from "./UsageCircles";
import { signOut, useSession } from "./session";
import { useChats } from "./useChats";

export const NAV_ITEMS = [
  { href: "/", label: "Chat", icon: MessageSquare },
  { href: "/shelf", label: "Shelf", icon: LayoutGrid },
  { href: "/constellation", label: "Constellation", icon: Orbit },
  { href: "/dashboard", label: "Ledger", icon: LayoutDashboard },
  { href: "/settings", label: "Method", icon: SlidersHorizontal },
];

/** Whether a nav item is the current page ("/chat/<id>" is still Chat). */
export function isNavActive(href: string, pathname: string | null): boolean {
  if (href === "/") return isChatPath(pathname);
  return pathname === href || !!pathname?.startsWith(`${href}/`);
}

const DrawerContext = createContext<{ open: boolean; setOpen: (open: boolean) => void }>({
  open: false,
  setOpen: () => {},
});

export function DrawerProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  // Moving to another page or chat closes it, as tapping a link should.
  useEffect(() => setOpen(false), [pathname]);
  return <DrawerContext.Provider value={{ open, setOpen }}>{children}</DrawerContext.Provider>;
}

export const useDrawer = () => useContext(DrawerContext);

/** The drawer itself; `children` is the chat list. */
export function NavDrawer({ children }: { children: React.ReactNode }) {
  const { open, setOpen } = useDrawer();
  const pathname = usePathname();
  const username = useSession();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  return (
    <div className={cn("md:hidden fixed inset-0 z-50", !open && "pointer-events-none")} aria-hidden={!open}>
      <div
        onClick={() => setOpen(false)}
        className={cn("absolute inset-0 bg-ink-950/70 transition-opacity duration-200", open ? "opacity-100" : "opacity-0")}
      />
      <nav
        aria-label="Menu"
        className={cn(
          "absolute inset-y-0 left-0 w-[86%] max-w-[340px] bg-ink-850 border-r border-ink-600 flex flex-col",
          "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] transition-transform duration-200 ease-out",
          open ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="flex items-center justify-between px-4 h-14 shrink-0">
          <span className="font-serif italic text-xl text-paper-100">Reading Room</span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close menu"
            className="h-10 w-10 -mr-2 flex items-center justify-center rounded-lg text-paper-400 hover:text-paper-200"
          >
            <X size={20} />
          </button>
        </div>

        <ul className="px-2 pb-2 flex flex-col gap-0.5 border-b border-ink-600 shrink-0">
          {NAV_ITEMS.filter((item) => item.href !== "/").map((item) => {
            const Icon = item.icon;
            const active = isNavActive(item.href, pathname);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] transition-colors",
                    active ? "bg-ink-700 text-brass-300" : "text-paper-300 hover:bg-ink-800"
                  )}
                >
                  <Icon size={17} />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>

        <div className="flex-1 min-h-0 flex flex-col">{children}</div>

        <div className="shrink-0 border-t border-ink-600 px-4 py-3 flex items-center gap-3">
          <UsageCircles />
          <div className="flex-1" />
          {username && (
            <button
              type="button"
              onClick={signOut}
              className="flex items-center gap-2 text-sm text-paper-400 hover:text-paper-200 px-2 py-2 rounded-lg"
            >
              <LogOut size={15} />
              Sign out
            </button>
          )}
        </div>
      </nav>
    </div>
  );
}

/**
 * The drawer on pages other than the chat, which renders its own (with the
 * chat list it already has loaded). Chats load the first time it opens.
 */
export function GlobalNavDrawer() {
  const pathname = usePathname();
  if (pathname === "/login" || isChatPath(pathname)) return null;
  return <GlobalNavDrawerInner />;
}

function GlobalNavDrawerInner() {
  const { chats, chatsLoaded, openChat, pinChat, renameChat, deleteChat } = useChats(null);
  return (
    <NavDrawer>
      <ChatList
        chats={chats}
        loading={!chatsLoaded}
        activeChatId={null}
        onSelect={(id) => openChat(id)}
        onNew={() => openChat(null)}
        onPin={pinChat}
        onRename={renameChat}
        onDelete={deleteChat}
      />
    </NavDrawer>
  );
}
