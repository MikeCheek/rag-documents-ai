// Placeholders shaped like the content that's loading, so the page keeps
// its layout instead of jumping when the data arrives.

import { cn } from "@/lib/utils";

export function SkeletonBar({ className }: { className?: string }) {
  return <div className={cn("rounded bg-ink-700/80", className)} />;
}

/** A conversation: a question on the right, an answer on the left, twice. */
export function ConversationSkeleton() {
  return (
    <div
      className="w-full mx-auto px-3 sm:px-6 py-5 sm:py-8 flex flex-col gap-6 animate-pulse"
      aria-busy="true"
      aria-label="Loading conversation"
    >
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-6" aria-hidden="true">
          <div className="flex justify-end">
            <SkeletonBar className={cn("h-10 rounded-2xl", i ? "w-1/3" : "w-1/2")} />
          </div>
          <div className="border-l-2 border-ink-700 pl-3 sm:pl-4 flex flex-col gap-2 sm:max-w-[80%]">
            <SkeletonBar className="h-3.5 w-full" />
            <SkeletonBar className="h-3.5 w-11/12" />
            <SkeletonBar className="h-3.5 w-4/5" />
            {!i && <SkeletonBar className="h-3.5 w-2/3" />}
            <div className="flex gap-2 mt-2">
              <SkeletonBar className="h-6 w-28 rounded-full" />
              <SkeletonBar className="h-6 w-24 rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Rows of the chat list. */
export function ChatListSkeleton() {
  return (
    <div className="flex flex-col gap-2 px-1.5 animate-pulse" aria-busy="true" aria-label="Loading chats">
      <SkeletonBar className="h-2.5 w-14 mb-1" />
      {Array.from({ length: 6 }, (_, i) => (
        <SkeletonBar key={i} className="h-7 rounded-md" />
      ))}
    </div>
  );
}

/** Lines of a document's text. */
export function TextSkeleton({ lines = 14 }: { lines?: number }) {
  const widths = ["w-full", "w-11/12", "w-full", "w-4/5", "w-full", "w-10/12", "w-2/3"];
  return (
    <div className="flex flex-col gap-2.5 animate-pulse" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <SkeletonBar key={i} className={cn("h-3.5", i % 6 === 5 ? "w-1/2 mb-3" : widths[i % widths.length])} />
      ))}
    </div>
  );
}

/** Cards in a grid, for dashboard-like pages. */
export function CardGridSkeleton({ cards = 4, tall = false }: { cards?: number; tall?: boolean }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 animate-pulse" aria-hidden="true">
      {Array.from({ length: cards }, (_, i) => (
        <div key={i} className={cn("rounded-lg border border-ink-600 bg-ink-800 p-4 flex flex-col gap-3", tall && "h-48")}>
          <SkeletonBar className="h-2.5 w-20" />
          <SkeletonBar className="h-6 w-16" />
          <SkeletonBar className="h-2.5 w-24 mt-auto" />
        </div>
      ))}
    </div>
  );
}
