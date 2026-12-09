import type { AppSettings } from "@/types";

export function parseLocalLlm(value: unknown): NonNullable<AppSettings["localLlm"]> {
  const { baseUrl, model } = (value ?? {}) as { baseUrl?: unknown; model?: unknown };
  const url = typeof baseUrl === "string" && baseUrl.length <= 2048 && URL.canParse(baseUrl.trim())
    ? new URL(baseUrl.trim())
    : null;
  if (
    !url || !["http:", "https:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(url.hostname) ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new Error("Enter a local HTTP(S) API base URL on localhost, 127.0.0.1, [::1], or host.docker.internal.");
  }
  if (typeof model !== "string" || !model.trim() || model.trim().length > 200) {
    throw new Error("Enter a model ID of up to 200 characters.");
  }
  return { baseUrl: url.href.replace(/\/+$/, ""), model: model.trim() };
}
