// Finds the PDF behind a web result, so "Add to shelf" can add the paper
// or report itself rather than the page that links to it.
//
// Signals, most reliable first:
//  - The URL itself is a PDF (path ends in .pdf).
//  - <meta name="citation_pdf_url">: the Highwire/Google Scholar tag that
//    arXiv, PubMed Central, most journals and university repositories put
//    on an article's landing page.
//  - <link rel="alternate" type="application/pdf" href="...">.
//  - Known landing pages: arXiv /abs/<id> -> /pdf/<id>.
//  - A link to a .pdf that says it's the PDF/download/full text, or the
//    only .pdf link on the page. Several unlabeled .pdf links (a page of
//    reports, a site's policies) are ambiguous: none is picked.

import { decodeEntities, looksLikeHtml } from "./readable";
import { guardedRequest } from "@/lib/agent/ssrf-guard";
import type { WebSource } from "@/types";

function absolute(href: string, base: string): string | null {
  try {
    const url = new URL(decodeEntities(href.trim()), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The URL's path ends in .pdf (query strings allowed). */
export function isPdfUrl(url: string): boolean {
  try {
    return /\.pdf$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** arXiv abstract pages have a predictable PDF. */
function knownPdfFor(url: string): string | null {
  try {
    const u = new URL(url);
    if (/(^|\.)arxiv\.org$/i.test(u.hostname)) {
      const m = u.pathname.match(/^\/abs\/(.+)$/);
      if (m) return `https://arxiv.org/pdf/${m[1]}`;
    }
  } catch {
    // not a URL
  }
  return null;
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

/** The PDF a page offers, or null. `pageUrl` resolves relative links. */
export function findPdfLink(html: string, pageUrl: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = (attr(tag, "name") ?? attr(tag, "property") ?? "").toLowerCase();
    if (name === "citation_pdf_url" || name === "eprints.document_url" || name === "bepress_citation_pdf_url") {
      const href = attr(tag, "content");
      const url = href ? absolute(href, pageUrl) : null;
      if (url) return url;
    }
  }

  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if ((attr(tag, "type") ?? "").toLowerCase() === "application/pdf") {
      const href = attr(tag, "href");
      const url = href ? absolute(href, pageUrl) : null;
      if (url) return url;
    }
  }

  const known = knownPdfFor(pageUrl);
  if (known) return known;

  // Links to PDFs, with what they say.
  const anchors: { url: string; labeled: boolean }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[1], "href");
    const url = href ? absolute(href, pageUrl) : null;
    if (!url || !isPdfUrl(url)) continue;
    const label = `${m[2].replace(/<[^>]+>/g, " ")} ${attr(m[1], "title") ?? ""} ${attr(m[1], "aria-label") ?? ""}`;
    anchors.push({ url, labeled: /\b(pdf|download|full[\s-]?text|paper|report)\b/i.test(label) || attr(m[1], "download") !== null });
  }
  const distinct = Array.from(new Set(anchors.map((a) => a.url)));
  if (distinct.length === 1) return distinct[0];
  const labeled = Array.from(new Set(anchors.filter((a) => a.labeled).map((a) => a.url)));
  return labeled.length === 1 ? labeled[0] : null;
}

// Probing pages the agent only saw in search results: remembered for an
// hour, so re-opening a chat or a repeated search doesn't fetch again.
const probeCache = new Map<string, { at: number; pdfUrl: string | null }>();
const PROBE_TTL_MS = 60 * 60 * 1000;
const PROBE_MAX_BYTES = 600_000;

/** The PDF behind one URL: the URL itself, or one its page links to. */
export async function probePdfUrl(url: string, timeoutMs = 4_000): Promise<string | null> {
  if (isPdfUrl(url)) return url;
  const known = knownPdfFor(url);
  if (known) return known;

  const hit = probeCache.get(url);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.pdfUrl;

  let pdfUrl: string | null = null;
  try {
    const res = await guardedRequest(url, {
      method: "GET",
      timeoutMs,
      maxBytes: PROBE_MAX_BYTES,
      headers: {
        Accept: "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; ReadingRoom/1.0)",
      },
    });
    if (res.ok) {
      if ((res.contentType ?? "").toLowerCase().startsWith("application/pdf")) pdfUrl = res.finalUrl;
      else if (looksLikeHtml(res.contentType, res.body)) pdfUrl = findPdfLink(res.text, res.finalUrl);
    }
  } catch {
    // Unreachable or refused: no PDF found, which is the safe answer.
  }
  probeCache.set(url, { at: Date.now(), pdfUrl });
  return pdfUrl;
}

/**
 * Fills in `pdfUrl` on web sources that don't have one yet, checking up
 * to `max` of them in parallel (pages the agent read already know). A
 * source with no PDF gets `pdfUrl: null`, so it isn't checked again.
 */
export async function detectPdfs(sources: WebSource[], max = 8, timeoutMs = 4_000): Promise<WebSource[]> {
  const unchecked = sources.filter((s) => s.pdfUrl === undefined).slice(0, max);
  const found = new Map(
    await Promise.all(unchecked.map(async (s) => [s.url, await probePdfUrl(s.url, timeoutMs)] as const))
  );
  return sources.map((s) => (found.has(s.url) ? { ...s, pdfUrl: found.get(s.url)! } : s));
}
