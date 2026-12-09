// Turns a web page's HTML into readable Markdown-ish text: the article,
// without navigation, scripts, styles, cookie banners and the like. Used
// both when the agent reads a page (fetch_web_page) and when a page is
// added to the Shelf, so the two see the same text.
//
// Deliberately dependency-free and regex-based: it doesn't need to be a
// perfect HTML parser, only to keep paragraphs, headings, lists and
// links' text in order, and drop the page chrome around them.

export type ReadablePage = {
  title: string | null;
  siteName: string | null;
  author: string | null;
  publishedAt: string | null;
  description: string | null;
  /** Markdown-ish text: blank lines between blocks, "# " headings, "- " list items. */
  text: string;
};

// Elements whose whole content is never part of the article.
const DROP_WITH_CONTENT = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "form",
  "button",
  "select",
  "nav",
  "header",
  "footer",
  "aside",
  "dialog",
  "figure",
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  middot: "·",
  bull: "•",
  euro: "€",
  pound: "£",
  times: "×",
  agrave: "à",
  egrave: "è",
  eacute: "é",
  igrave: "ì",
  ograve: "ò",
  ugrave: "ù",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

function metaContent(html: string, keys: string[]): string | null {
  for (const key of keys) {
    // <meta property="og:title" content="..."> in either attribute order.
    const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`, "i");
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`, "i");
    const m = html.match(re1) ?? html.match(re2);
    const value = m?.[1] ? decodeEntities(m[1]).trim() : "";
    if (value) return value;
  }
  return null;
}

/** The inner HTML of the first <tag>…</tag>, or null. */
function firstElement(html: string, tag: string): string | null {
  const m = html.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1] : null;
}

export function htmlToReadable(html: string): ReadablePage {
  const titleTag = firstElement(html, "title");
  const title =
    metaContent(html, ["og:title", "twitter:title"]) ??
    (titleTag ? decodeEntities(titleTag.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() || null : null);

  let body = html.replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of DROP_WITH_CONTENT) {
    body = body.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi"), " ");
  }
  // Elements hidden from readers (cookie banners, menus, modals).
  // (Not the bare `hidden` attribute: a regex can't tell it from a
  // "hidden" CSS class, which responsive sites put on real content.)
  body = body.replace(/<(\w+)\b[^>]*\saria-hidden=["']true["'][^>]*>[\s\S]*?<\/\1>/gi, " ");

  // Prefer the page's own idea of its main content when it marks one.
  // Pages with several <article>s (blog indexes) keep them all.
  const articles = body.match(/<article\b[^>]*>[\s\S]*?<\/article>/gi);
  const main = firstElement(body, "main");
  if (articles && articles.join("").replace(/<[^>]+>/g, "").trim().length > 400) {
    body = articles.join("\n");
  } else if (main && main.replace(/<[^>]+>/g, "").trim().length > 400) {
    body = main;
  } else {
    body = firstElement(body, "body") ?? body;
  }

  const text = body
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
      const heading = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      return heading ? `\n\n${"#".repeat(Number(level))} ${heading}\n\n` : "\n\n";
    })
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/li>/gi, "")
    .replace(/<\/(p|div|section|article|main|ul|ol|table|tr|blockquote|pre|dl|dd|dt|h[1-6])>/gi, "\n\n")
    .replace(/<(p|div|section|ul|ol|table|tr|blockquote|pre|dl)\b[^>]*>/gi, "\n\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .split("\n")
    .map((line) => decodeEntities(line).replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/^- *$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    title,
    siteName: metaContent(html, ["og:site_name", "application-name"]),
    author: metaContent(html, ["author", "article:author", "twitter:creator"]),
    publishedAt: metaContent(html, ["article:published_time", "datePublished", "date", "pubdate"]),
    description: metaContent(html, ["og:description", "description", "twitter:description"]),
    text,
  };
}

/** Whether a Content-Type (or, failing that, the body itself) is HTML. */
export function looksLikeHtml(contentType: string | null, body: Buffer): boolean {
  if (contentType) return /html|xml/i.test(contentType);
  return /^\s*(<!doctype html|<html|<head|<body)/i.test(body.subarray(0, 512).toString("utf-8"));
}
