// Today's date for the agent's system prompt. Without it, a model asked for
// "flights next week" falls back on a date from its training data (a local
// Qwen3 8B chose 2023-10-26) and tools reject it, or worse, accept it.

/** `value` when it's a time zone this runtime knows ("Europe/Rome"), else undefined. */
export function validTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return undefined;
  }
}

/**
 * "Today is Wednesday, 16 December 2026, 18:23 (Europe/Rome)…", in the
 * user's time zone when the browser sent one, else the server's.
 */
export function todayLine(timeZone?: string, now = new Date()): string {
  const zone = validTimeZone(timeZone) ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(now);
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return `Today is ${parts} (${zone}), ${iso} in YYYY-MM-DD. Work out relative dates ("tomorrow", "next week", "in March") from it, and use it for any tool that needs a date. Never use a date from your training data.`;
}
