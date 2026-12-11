// When someone last used the app. Background work that would compete with
// them (describing document images with the local vision model, which
// takes minutes of CPU per image) waits until the app has been quiet for a
// while, and stops when they come back.
//
// Kept on globalThis: route handlers and the worker run in the same Node
// process but can be loaded as separate module copies.

declare global {
  // eslint-disable-next-line no-var
  var __readingRoomLastActivity: number | undefined;
}

/** Records that the user just did something (asked, uploaded, opened a document). */
export function markActivity(): void {
  globalThis.__readingRoomLastActivity = Date.now();
}

/** Milliseconds since the user last did something; since boot if never. */
export function msSinceActivity(now = Date.now()): number {
  const last = globalThis.__readingRoomLastActivity;
  if (last === undefined) {
    // Treat start-up as activity, so a restart doesn't jump straight in.
    globalThis.__readingRoomLastActivity = now;
    return 0;
  }
  return now - last;
}
