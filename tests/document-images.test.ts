import { describe, expect, it } from "vitest";
import { imageMarkdown, imageSearchText, toRgba, worthKeeping } from "@/lib/rag/document-images";
import { cloudLimitMessage } from "@/lib/rag/vision";
import { markActivity, msSinceActivity } from "@/lib/activity";

describe("worthKeeping", () => {
  it("keeps figures and drops icons, rules and slivers", () => {
    expect(worthKeeping(800, 600)).toBe(true);
    expect(worthKeeping(64, 64)).toBe(false); // icon
    expect(worthKeeping(150, 150)).toBe(false); // under the area floor
    expect(worthKeeping(2000, 120)).toBe(false); // a rule across the page
    expect(worthKeeping(900, 130)).toBe(true); // a wide strip of a chart
  });
});

describe("toRgba", () => {
  it("expands grey and RGB pixels, keeps RGBA as is", () => {
    expect(Array.from(toRgba(new Uint8ClampedArray([10, 20]), 2, 1, 1))).toEqual([10, 10, 10, 255, 20, 20, 20, 255]);
    expect(Array.from(toRgba(new Uint8ClampedArray([1, 2, 3]), 1, 1, 3))).toEqual([1, 2, 3, 255]);
    const rgba = new Uint8ClampedArray([1, 2, 3, 4]);
    expect(toRgba(rgba, 1, 1, 4)).toBe(rgba);
  });
});

describe("image markdown and search text", () => {
  const doc = "11111111-1111-1111-1111-111111111111";
  const img = "22222222-2222-2222-2222-222222222222";
  it("links to the app's own image route with a caption", () => {
    expect(imageMarkdown(doc, img, "Paper [v2]", 4)).toBe(`![Paper v2, page 4](/api/documents/${doc}/images/${img})`);
    expect(imageMarkdown(doc, img, "Report", null)).toBe(`![Report](/api/documents/${doc}/images/${img})`);
  });
  it("says where the image is from before what it shows", () => {
    expect(imageSearchText("Report", 2, "A bar chart.")).toBe('Image from "Report", page 2. A bar chart.');
  });
});

describe("cloudLimitMessage", () => {
  const until = new Date("2026-12-13T00:00:00Z");
  it("names the reset time in the user's zone", () => {
    expect(cloudLimitMessage({ ok: false, reason: "daily_limit", until }, "Europe/Rome")).toBe(
      "The cloud image limit for today is reached until 01:00."
    );
    expect(cloudLimitMessage({ ok: false, reason: "busy", until }, "UTC")).toContain("trying again after 00:00");
    expect(cloudLimitMessage({ ok: true })).toBe("");
  });
});

describe("activity", () => {
  it("counts from the last thing the user did", () => {
    markActivity();
    expect(msSinceActivity()).toBeLessThan(1_000);
    expect(msSinceActivity(Date.now() + 60_000)).toBeGreaterThanOrEqual(59_000);
  });
});
