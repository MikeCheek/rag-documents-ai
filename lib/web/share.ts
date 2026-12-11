// Helpers for things shared to the app from a phone (app/share/route.ts).

/** The first web address in a shared text ("Read this: https://…" from many apps). */
export function sharedUrl(...values: (string | null)[]): string | null {
  for (const v of values) {
    const m = v?.match(/https?:\/\/[^\s<>"']+/i);
    if (m) return m[0].replace(/[).,;!?]+$/, "");
  }
  return null;
}
