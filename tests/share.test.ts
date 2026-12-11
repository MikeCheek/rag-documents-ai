import { describe, expect, it } from "vitest";
import { sharedUrl } from "@/lib/web/share";

describe("sharedUrl", () => {
  it("prefers the url field", () => {
    expect(sharedUrl("https://a.example/x", "see https://b.example")).toBe("https://a.example/x");
  });
  it("finds a link inside shared text", () => {
    expect(sharedUrl(null, "Interesting paper: https://arxiv.org/abs/2403.03206.")).toBe("https://arxiv.org/abs/2403.03206");
    expect(sharedUrl("", "(https://example.com/page)")).toBe("https://example.com/page");
  });
  it("is null without a web address", () => {
    expect(sharedUrl(null, "just some words")).toBeNull();
    expect(sharedUrl(null, null)).toBeNull();
  });
});
