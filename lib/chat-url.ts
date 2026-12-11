/** The chat id in a /chat/<id> path, or null on "/" (a new, unsaved chat). */
export function chatIdFromPath(pathname: string | null): string | null {
  const match = pathname?.match(/^\/chat\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Whether a path is one of the chat pages ("/" or "/chat/<id>"). */
export function isChatPath(pathname: string | null): boolean {
  return pathname === "/" || !!pathname?.startsWith("/chat/");
}
