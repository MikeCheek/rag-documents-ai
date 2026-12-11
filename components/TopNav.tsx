"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, Menu, SquarePen } from "lucide-react";
import { ModeToggle } from "./ModeToggle";
import { cn } from "@/lib/utils";
import { isChatPath } from "@/lib/chat-url";
import { UsageCircles } from "./UsageCircles";
import { BackgroundWork } from "./BackgroundWork";
import { NAV_ITEMS, isNavActive, useDrawer } from "./MobileNav";
import { signOut, useSession } from "./session";

/**
 * When a session expires while the app is open, API calls start failing
 * with 401: send the user to sign in again (and back here afterwards)
 * instead of leaving every panel showing errors.
 */
function useRedirectOnSignedOut() {
  useEffect(() => {
    const original = window.fetch;
    let redirecting = false;
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const res = await original(...args);
      const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
      const path = new URL(url, window.location.href).pathname;
      if (res.status === 401 && path.startsWith("/api/") && !path.startsWith("/api/auth/") && !redirecting) {
        redirecting = true;
        const here = window.location.pathname + window.location.search;
        window.location.assign(`/login?next=${encodeURIComponent(here)}`);
      }
      return res;
    };
    return () => {
      window.fetch = original;
    };
  }, []);
}

export function TopNav() {
  const pathname = usePathname();
  const username = useSession();
  const router = useRouter();
  const { setOpen } = useDrawer();
  useRedirectOnSignedOut();

  // The login page stands alone.
  if (pathname === "/login") return null;

  const onChat = isChatPath(pathname);
  const pageLabel = NAV_ITEMS.find((item) => isNavActive(item.href, pathname))?.label ?? "Reading Room";

  return (
    <>
      {/* Phones: menu · mode (or page name) · new chat, as in the ChatGPT and Claude apps. */}
      <header className="md:hidden shrink-0 border-b border-ink-600 bg-ink-850 pt-[env(safe-area-inset-top)]">
        <div className="h-14 grid grid-cols-[auto_1fr_auto] items-center gap-2 px-2">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            className="h-10 w-10 flex items-center justify-center rounded-lg text-paper-300 hover:bg-ink-800"
          >
            <Menu size={21} />
          </button>
          <div className="flex justify-center min-w-0">
            {onChat ? (
              <ModeToggle />
            ) : (
              <span className="font-serif italic text-lg text-paper-100 truncate">{pageLabel}</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <BackgroundWork />
            <button
              type="button"
              onClick={() => router.push("/")}
              aria-label="New chat"
              className="h-10 w-10 flex items-center justify-center rounded-lg text-paper-300 hover:bg-ink-800"
            >
              <SquarePen size={19} />
            </button>
          </div>
        </div>
      </header>

      <header className="hidden md:flex h-14 shrink-0 border-b border-ink-600 bg-ink-850 items-center justify-between px-4">
        <div className="flex items-center gap-1 min-w-0">
          <Link href="/" className="font-serif italic text-lg text-paper-100 mr-3 shrink-0 whitespace-nowrap">
            Reading Room
          </Link>
          <nav className="flex items-center gap-1 overflow-x-auto">
            {NAV_ITEMS.map((item) => {
              const active = isNavActive(item.href, pathname);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg border whitespace-nowrap transition-colors",
                    active
                      ? "border-brass-400/60 text-brass-300 bg-brass-400/5"
                      : "border-transparent text-paper-400 hover:text-paper-200 hover:bg-ink-800"
                  )}
                >
                  <Icon size={14} />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3 shrink-0 pl-3">
          <BackgroundWork />
          <ModeToggle />
          <UsageCircles />
          {username && (
            <button
              onClick={signOut}
              title={`Signed in as ${username}`}
              className="flex items-center gap-1.5 text-xs text-paper-400 hover:text-paper-200 px-2 py-1.5 rounded-lg hover:bg-ink-800 transition-colors"
            >
              <LogOut size={14} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          )}
        </div>
      </header>
    </>
  );
}
