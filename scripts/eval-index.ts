// Experiments on how the library is indexed (passage size, embedding
// model), without touching the live index: each document's text is
// rebuilt from its stored passages, chunked and embedded again in memory,
// and the eval questions are run against it with a stand-in for the app's
// search (vector + keyword search fused by RRF, then BM25 reranking to the
// top 5). The current setup is one of the variants, so all are compared on
// the same terms; its numbers also show how close the stand-in is to the
// real search (npm run eval).
//
//   npm run eval:index                                  # default grid
//   npm run eval:index -- --words 180,300 --models Xenova/multilingual-e5-small,Xenova/multilingual-e5-base
//
// Embeddings are cached (eval/cache/), so a rerun only embeds what's new.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { config } from "dotenv";

config({ path: ".env.local" });
config();

const value = (args: string[], name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};

type Passage = { documentName: string; content: string };

async function main() {
  const args = process.argv.slice(2);
  const wordSizes = (value(args, "words") ?? "180,300").split(",").map(Number);
  const models = (value(args, "models") ?? "Xenova/multilingual-e5-small,Xenova/multilingual-e5-base").split(",");
  const file = value(args, "file") ?? "eval/questions.json";

  const { asc, eq } = await import("drizzle-orm");
  const { getDb, chunksTable, documentsTable } = await import("@/db");
  const { rebuildSegments } = await import("@/lib/rag/document-text");
  const { chunkPages, chunkText } = await import("@/lib/rag/chunk");
  const { getLemmaTokens } = await import("@/lib/rag/local-nlp");
  const { bm25Rank } = await import("@/lib/rag/bm25");
  const { reciprocalRankFusion } = await import("@/lib/rag/fusion");
  const { validateCases, firstHitRank, summarize } = await import("@/lib/eval/score");
  const { pipeline } = await import("@xenova/transformers");

  const cases = validateCases(JSON.parse(await readFile(file, "utf-8"))).filter((c) => !c.unanswerable);

  // Each document's text, page by page, from its stored passages.
  const db = getDb();
  const docs = await db
    .select({ id: documentsTable.id, name: documentsTable.name })
    .from(documentsTable)
    .where(eq(documentsTable.status, "ready"));
  const texts: { name: string; pages: string[] | null; text: string }[] = [];
  for (const doc of docs) {
    const rows = await db
      .select({ chunkIndex: chunksTable.chunkIndex, content: chunksTable.content, pageStart: chunksTable.pageStart, pageEnd: chunksTable.pageEnd })
      .from(chunksTable)
      .where(eq(chunksTable.documentId, doc.id))
      .orderBy(asc(chunksTable.chunkIndex));
    const segments = rebuildSegments(rows);
    if (segments.every((s) => s.pageStart !== null)) {
      const byPage = new Map<number, string[]>();
      for (const s of segments) byPage.set(s.pageStart!, [...(byPage.get(s.pageStart!) ?? []), s.text]);
      const last = Math.max(...byPage.keys());
      texts.push({ name: doc.name, pages: Array.from({ length: last }, (_, i) => (byPage.get(i + 1) ?? []).join(" ")), text: "" });
    } else {
      texts.push({ name: doc.name, pages: null, text: segments.map((s) => s.text).join(" ") });
    }
  }
  console.log(`${docs.length} documents, ${cases.length} questions\n`);

  await mkdir("eval/cache", { recursive: true });
  const rows: string[] = [];

  for (const words of wordSizes) {
    const passages: Passage[] = texts.flatMap((t) =>
      (t.pages ? chunkPages(t.pages, { chunkSize: words, overlap: Math.round(words / 6) }).map((c) => c.content) : chunkText(t.text, { chunkSize: words, overlap: Math.round(words / 6) })).map(
        (content) => ({ documentName: t.name, content })
      )
    );
    // Keyword index (BM25 over lemmas), built once per passage size.
    const lemmas = await Promise.all(passages.map((p) => getLemmaTokens(p.content)));
    const df = new Map<string, number>();
    for (const terms of lemmas) for (const t of new Set(terms)) df.set(t, (df.get(t) ?? 0) + 1);
    const avgLen = lemmas.reduce((n, l) => n + l.length, 0) / lemmas.length;
    const keywordTop = async (query: string, k: number) => {
      const q = new Set(await getLemmaTokens(query));
      const scores = lemmas.map((terms, i) => {
        let score = 0;
        const tf = new Map<string, number>();
        for (const t of terms) if (q.has(t)) tf.set(t, (tf.get(t) ?? 0) + 1);
        for (const [t, f] of tf) {
          const idf = Math.log(1 + (passages.length - df.get(t)! + 0.5) / (df.get(t)! + 0.5));
          score += idf * ((f * 2.5) / (f + 1.5 * (0.25 + (0.75 * terms.length) / avgLen)));
        }
        return { i, score };
      });
      return scores.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, k).map((s) => s.i);
    };

    for (const model of models) {
      const cacheFile = `eval/cache/${model.replace(/\W+/g, "_")}-${words}.json`;
      let vectors: number[][] | null = null;
      try {
        const cached = JSON.parse(await readFile(cacheFile, "utf-8"));
        if (cached.count === passages.length) vectors = cached.vectors;
      } catch {}
      const embed = (await pipeline("feature-extraction", model, { quantized: true })) as any;
      const run = async (batch: string[]) => {
        const out = await embed(batch, { pooling: "mean", normalize: true });
        const dim = out.dims[1];
        return batch.map((_, i) => Array.from((out.data as Float32Array).subarray(i * dim, (i + 1) * dim)));
      };
      if (!vectors) {
        vectors = [];
        const started = Date.now();
        for (let i = 0; i < passages.length; i += 16) {
          vectors.push(...(await run(passages.slice(i, i + 16).map((p) => `passage: ${p.content}`))));
          const done = Math.min(passages.length, i + 16);
          const eta = ((Date.now() - started) / done) * (passages.length - done) / 60_000;
          process.stdout.write(`\r  ${model} @ ${words} words: embedding ${done}/${passages.length} (~${eta.toFixed(0)} min left)   `);
        }
        await writeFile(cacheFile, JSON.stringify({ count: passages.length, vectors }));
        process.stdout.write("\n");
      }

      const ranks: (number | null)[] = [];
      for (const c of cases) {
        const [qv] = await run([`query: ${c.question}`]);
        const sims = vectors.map((v, i) => ({ i, s: v.reduce((n, x, j) => n + x * qv[j], 0) }));
        const vectorTop = sims.filter((x) => x.s >= 0.25).sort((a, b) => b.s - a.s).slice(0, 12).map((x) => x.i);
        const keyword = await keywordTop(c.question, 12);
        const fused = (keyword.length ? reciprocalRankFusion([vectorTop, keyword], (i) => i).map(({ item }) => item) : vectorTop).slice(0, 12);
        const candidates = fused.map((i) => ({
          chunkId: i, documentId: "", documentName: passages[i].documentName, content: passages[i].content,
          chunkIndex: 0, pageStart: null, pageEnd: null, similarity: sims[i].s,
        }));
        const top = await bm25Rank(c.question, candidates as any, 5);
        ranks.push(firstHitRank(c, top));
      }
      const s = summarize(ranks);
      const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(5);
      rows.push(`${model.split("/").pop()!.padEnd(24)} ${String(words).padStart(5)}  ${String(passages.length).padStart(8)}  ${pct(s.hitAt1)}  ${pct(s.hitAtK)}  ${s.mrr.toFixed(2).padStart(5)}`);
      console.log(rows[rows.length - 1]);
    }
  }

  console.log("\nmodel                    words  passages  hit@1  hit@5   MRR");
  for (const r of rows) console.log(r);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
