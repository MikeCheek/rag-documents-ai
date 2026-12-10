// A reranker that runs on this machine: a cross-encoder reads the question
// and each passage together and scores how well the passage answers it.
// Better ranking than BM25's word overlap (it understands paraphrase), and
// unlike BM25 its scores mean the same thing from one question to the
// next, so the retrieval check (lib/rag/sufficiency.ts) can trust them,
// as it does Cohere's. No API, no key; the model is downloaded once
// (~280 MB) into the same cache as the embedding model.
//
// RERANKER_MODEL picks another cross-encoder in ONNX form, e.g. the much
// smaller and faster, English-only Xenova/ms-marco-MiniLM-L-6-v2.

export const DEFAULT_RERANKER_MODEL = "Xenova/bge-reranker-base";

export function currentRerankerModel(): string {
  return process.env.RERANKER_MODEL?.trim() || DEFAULT_RERANKER_MODEL;
}

/** Passages scored per forward pass: bounded memory on long passages. */
const BATCH = 8;

type Loaded = { tokenizer: any; model: any };
const loaded = new Map<string, Promise<Loaded>>();

function load(name: string): Promise<Loaded> {
  let entry = loaded.get(name);
  if (!entry) {
    entry = (async () => {
      const { AutoTokenizer, AutoModelForSequenceClassification } = await import("@xenova/transformers");
      const [tokenizer, model] = await Promise.all([
        AutoTokenizer.from_pretrained(name),
        AutoModelForSequenceClassification.from_pretrained(name, { quantized: true }),
      ]);
      return { tokenizer, model };
    })();
    // A failed load (no network for the first download) is retried next time.
    entry.catch(() => loaded.delete(name));
    loaded.set(name, entry);
  }
  return entry;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Relevance of each passage to the query, from 0 to 1. */
export async function crossEncoderScores(query: string, passages: string[], abortSignal?: AbortSignal): Promise<number[]> {
  const { tokenizer, model } = await load(currentRerankerModel());
  const scores: number[] = [];
  for (let i = 0; i < passages.length; i += BATCH) {
    if (abortSignal?.aborted) throw abortSignal.reason ?? new Error("Aborted");
    const batch = passages.slice(i, i + BATCH);
    const inputs = tokenizer(new Array(batch.length).fill(query), {
      text_pair: batch,
      padding: true,
      truncation: true,
      max_length: 512,
    });
    const { logits } = await model(inputs);
    // One logit per pair (dims [n, 1]); some models emit two classes, where
    // the last is "relevant".
    const width = logits.dims[1] ?? 1;
    const data = logits.data as Float32Array;
    for (let j = 0; j < batch.length; j++) scores.push(sigmoid(data[j * width + width - 1]));
  }
  return scores;
}
