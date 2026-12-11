import { describe, expect, it, vi } from "vitest";
vi.mock("@/db", () => ({}));
const { morningBody } = await import("@/lib/notify/events");
const { validSubscription } = await import("@/lib/notify/push");

describe("morningBody", () => {
  it("names the extract and the cards due", () => {
    expect(morningBody("SLA vs. DLP", 3)).toBe("SLA vs. DLP · 3 review cards due");
    expect(morningBody("SLA vs. DLP", 1)).toBe("SLA vs. DLP · 1 review card due");
    expect(morningBody(null, 0)).toBe("A passage from your Shelf");
  });
});

describe("validSubscription", () => {
  const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "k", auth: "a" } };
  it("accepts a browser subscription", () => {
    expect(validSubscription(good)).toEqual(good);
  });
  it("refuses anything else", () => {
    expect(validSubscription({ ...good, endpoint: "http://insecure.example" })).toBeNull();
    expect(validSubscription({ endpoint: good.endpoint })).toBeNull();
    expect(validSubscription(null)).toBeNull();
  });
});
