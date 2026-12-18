import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Stored chat attachments against a real Postgres (TEST_DATABASE_URL);
// skipped otherwise. Embeddings are stubbed: one axis per topic word.
const url = process.env.TEST_DATABASE_URL;
const TOPICS = ["battery", "warranty", "invoice", "recipe"];
function fakeEmbedding(text: string): number[] {
  const v = new Array(384).fill(0);
  TOPICS.forEach((t, i) => text.toLowerCase().includes(t) && (v[i] = 1));
  if (v.every((x) => x === 0)) v[383] = 1;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}
vi.mock("@/lib/rag/embeddings", () => ({
  EMBEDDING_DIMENSIONS: 384,
  currentEmbeddingModel: () => "test-model",
  generateEmbedding: async (t: string) => fakeEmbedding(t),
  generateEmbeddings: async (ts: string[]) => ts.map(fakeEmbedding),
}));

describe.skipIf(!url)("chat attachments (real Postgres)", () => {
  let lib: typeof import("@/lib/rag/attachments");
  let schema: typeof import("@/db");
  let chatId: string;
  let otherChatId: string;

  // A long report: filler, then the warranty terms far past the start.
  const filler = Array.from({ length: 400 }, (_, i) => `Section ${i} describes general operation in plain words.`).join(" ");
  const report = `${filler} The warranty lasts 36 months from the date on the invoice. ${filler}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    schema = await import("@/db");
    lib = await import("@/lib/rag/attachments");
    const db = schema.getDb();
    [{ id: chatId }] = await db.insert(schema.chatsTable).values({ title: "attachments test" }).returning();
    [{ id: otherChatId }] = await db.insert(schema.chatsTable).values({ title: "other chat" }).returning();
  });

  afterAll(async () => {
    const { inArray } = await import("drizzle-orm");
    await schema.getDb().delete(schema.chatsTable).where(inArray(schema.chatsTable.id, [chatId, otherChatId]));
  });

  it("stores a file, sends the parts that matter when it's too long, and links it to the chat", async () => {
    const id = await lib.storeAttachment({ name: "report.txt", mimeType: "text/plain", data: Buffer.from(report), text: report });
    const loaded = await lib.loadChatFiles([{ id }], null);
    if (typeof loaded === "string") throw new Error(loaded);
    expect(loaded[0]).toMatchObject({ id, name: "report.txt", chars: report.length });

    const [fitted] = await lib.fitFiles(loaded, 6_000, "How long is the warranty?");
    expect(fitted.truncated).toBe(true);
    expect(fitted.text.length).toBeLessThanOrEqual(6_000);
    expect(fitted.text.startsWith("Section 0 ")).toBe(true);
    expect(fitted.text).toContain("The warranty lasts 36 months");
    expect(fitted.text).toMatch(/\[… from character [\d,]+ …\]/);

    await lib.linkAttachments(loaded, chatId);
    expect((await lib.chatAttachmentList(chatId)).map((a) => a.name)).toEqual(["report.txt"]);
    // Once linked, another chat can't use it.
    expect(await lib.loadChatFiles([{ id }], otherChatId)).toMatch(/expired or belongs to another chat/);
    expect(typeof (await lib.loadChatFiles([{ id }], chatId))).not.toBe("string");

    const hits = await lib.searchAttachmentChunks([id], "warranty terms", 3);
    expect(hits[0].content).toContain("warranty");
    expect(hits[0].start).toBeGreaterThan(10_000);
    expect((await lib.attachmentData(id))?.data.toString()).toBe(report);
  });

  it("deletes a chat's files with the chat", async () => {
    const { eq } = await import("drizzle-orm");
    const db = schema.getDb();
    const [{ id: tempChat }] = await db.insert(schema.chatsTable).values({ title: "temp" }).returning();
    const id = await lib.storeAttachment({ name: "a.csv", mimeType: "text/csv", data: Buffer.from("a,b\n1,2"), text: "a,b\n1,2" });
    await lib.linkAttachments([{ id, name: "a.csv", mimeType: "text/csv", text: "", chars: 0, truncated: false }], tempChat);
    await db.delete(schema.chatsTable).where(eq(schema.chatsTable.id, tempChat));
    expect(await lib.attachmentData(id)).toBeNull();
  });
});
