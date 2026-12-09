import { describe, expect, it } from "vitest";
import { decodeEntities, htmlToReadable, looksLikeHtml } from "@/lib/web/readable";
import { documentNameFor, normalizeSourceUrl } from "@/lib/web/import";

const filler = "This sentence is part of the article body and is long enough to count. ".repeat(8);

describe("htmlToReadable", () => {
  it("keeps the article and drops page chrome", () => {
    const html = `<!doctype html><html><head>
      <title>Fallback title</title>
      <meta property="og:title" content="Real &amp; Proper Title">
      <meta property="og:site_name" content="Example News">
      <meta name="author" content="Ada Lovelace">
      <style>.x{color:red}</style><script>alert("x")</script>
    </head><body>
      <nav><a href="/">Home</a><a href="/about">About</a></nav>
      <div class="cookie" aria-hidden="true"><p>We use cookies</p></div>
      <article>
        <h1>Engines</h1>
        <p>${filler}</p>
        <h2>Notes</h2>
        <ul><li>First &mdash; one</li><li>Second</li></ul>
        <p>Caf&eacute; &#8364;5 &#x2014; done</p>
      </article>
      <footer>© 2026 Example</footer>
    </body></html>`;
    const page = htmlToReadable(html);
    expect(page.title).toBe("Real & Proper Title");
    expect(page.siteName).toBe("Example News");
    expect(page.author).toBe("Ada Lovelace");
    expect(page.text).toMatch(/^# Engines\n\nThis sentence/);
    expect(page.text).toContain("## Notes");
    expect(page.text).toContain("- First — one\n- Second");
    expect(page.text).toContain("Café €5 — done");
    for (const chrome of ["Home", "cookies", "alert", "color:red", "© 2026"]) {
      expect(page.text).not.toContain(chrome);
    }
  });

  it("keeps content in elements with a 'hidden' CSS class", () => {
    const page = htmlToReadable(`<body><div class="hidden md:block"><p>${filler}</p></div></body>`);
    expect(page.text).toContain("part of the article body");
  });

  it("falls back to <title> and the whole body", () => {
    const page = htmlToReadable("<html><head><title> Plain  page </title></head><body><p>Short text.</p></body></html>");
    expect(page.title).toBe("Plain page");
    expect(page.text).toBe("Short text.");
  });
});

describe("helpers", () => {
  it("decodes numeric and named entities, leaving unknown ones", () => {
    expect(decodeEntities("&lt;a&gt; &#39;x&#39; &unknown;")).toBe("<a> 'x' &unknown;");
  });

  it("detects HTML by content type or by sniffing", () => {
    expect(looksLikeHtml("text/html; charset=utf-8", Buffer.from(""))).toBe(true);
    expect(looksLikeHtml("application/pdf", Buffer.from("<html>"))).toBe(false);
    expect(looksLikeHtml(null, Buffer.from("  <!DOCTYPE html><html>"))).toBe(true);
  });

  it("treats URLs differing only by #fragment as the same page", () => {
    expect(normalizeSourceUrl("https://a.com/x?y=1#section")).toBe("https://a.com/x?y=1");
  });

  it("names documents after the title, else the path", () => {
    expect(documentNameFor(new URL("https://a.com/p"), 'Q3: "Results" / 2026', "md")).toBe("Q3 Results 2026.md");
    expect(documentNameFor(new URL("https://a.com/files/annual%20report.pdf"), null, "pdf")).toBe("annual report.pdf");
    expect(documentNameFor(new URL("https://a.com/"), null, "md")).toBe("a.com.md");
  });
});
