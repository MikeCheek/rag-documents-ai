import { describe, expect, it, vi } from "vitest";
import path from "node:path";

vi.mock("@/db", () => ({ getDb: () => ({}), documentsTable: {}, guideDocumentsTable: {} }));
vi.mock("@/lib/jobs/queue", () => ({ enqueueJob: vi.fn() }));

import { cleanGuideText, guideTitle, readGuideFiles } from "@/lib/docs/guide";

describe("cleanGuideText", () => {
  it("drops images and comments, and keeps only the text of relative links", () => {
    const md = [
      "# Title",
      "<!-- hidden -->",
      "![Shelf](docs/screenshots/shelf.png)",
      "",
      "",
      "",
      "See [the chat guide](02-chat.md#citations) and [Tailscale](https://tailscale.com).",
    ].join("\n");
    expect(cleanGuideText(md)).toBe(
      "# Title\n\nSee the chat guide and [Tailscale](https://tailscale.com)."
    );
  });

  it("removes inline images inside a sentence", () => {
    expect(cleanGuideText("A ![x](a.png) b")).toBe("A  b");
  });
});

describe("guideTitle", () => {
  it("uses the first top-level heading, without markdown emphasis", () => {
    expect(guideTitle("intro\n# The *Shelf* and `reader`\n## Sub", "04-shelf.md")).toBe("The Shelf and reader");
  });

  it("falls back to the file name without its number", () => {
    expect(guideTitle("no heading here", "07-settings_reference.md")).toBe("Settings reference");
  });
});

describe("readGuideFiles", () => {
  it("reads the README as the overview and every guide in order", async () => {
    const files = await readGuideFiles(path.resolve(__dirname, ".."));
    expect(files[0]).toMatchObject({ key: "README.md", title: "Overview" });
    const guides = files.slice(1).map((f) => f.key);
    expect(guides[0]).toBe("docs/guide/01-getting-started.md");
    expect(guides).toEqual([...guides].sort());
    expect(files.find((f) => f.key.endsWith("11-benchmarks.md"))?.title).toBe("Benchmarks");
    for (const f of files) expect(f.text).not.toMatch(/!\[/);
  });

  it("returns nothing where the files aren't shipped", async () => {
    expect(await readGuideFiles(path.resolve(__dirname, "fixtures"))).toEqual([]);
  });
});
