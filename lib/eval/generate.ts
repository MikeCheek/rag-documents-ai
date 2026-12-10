// Writing eval questions from your own documents (scripts/eval-generate.ts),
// so the retrieval eval has something to measure without hand-writing
// every case. Each question comes from one passage and names a phrase of
// it, so a hit means retrieval found that very passage.

import type { EvalCase } from "./score";

export type CandidatePassage = { documentName: string; chunkIndex: number; content: string };

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Passages worth asking about: long enough to hold a fact, and not a
 * reference list, table of contents or table of numbers.
 */
export function isAskable(content: string): boolean {
  const text = content.trim();
  if (text.length < 400) return false;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters / text.length < 0.6) return false; // mostly numbers or symbols
  if ((text.match(/\bet al\.|\bdoi\b|\[\d+\]/gi) ?? []).length >= 4) return false; // references
  if ((text.match(/\.{4,}|…{2,}/g) ?? []).length >= 3) return false; // table of contents
  return true;
}

/**
 * Spreads `count` picks across documents (round robin), each from a
 * different part of its document, using a seeded shuffle so a rerun with
 * the same seed picks the same passages.
 */
export function pickPassages(passages: CandidatePassage[], count: number, seed = 1): CandidatePassage[] {
  let state = seed >>> 0 || 1;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const byDoc = new Map<string, CandidatePassage[]>();
  for (const p of passages.filter((p) => isAskable(p.content))) {
    byDoc.set(p.documentName, [...(byDoc.get(p.documentName) ?? []), p]);
  }
  for (const list of byDoc.values()) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  }
  const docs = [...byDoc.keys()].sort();
  const picked: CandidatePassage[] = [];
  for (let round = 0; picked.length < count; round++) {
    let added = false;
    for (const doc of docs) {
      const next = byDoc.get(doc)![round];
      if (!next) continue;
      picked.push(next);
      added = true;
      if (picked.length === count) break;
    }
    if (!added) break;
  }
  return picked;
}

export const QUESTION_PROMPT = `You write test questions for a document search engine. Given one passage, write a question a real user might ask that this passage answers.

Rules:
- Ask about a specific fact, figure, definition or claim in the passage, not its general topic.
- Use your own words: don't copy the passage's phrasing, so the search can't just match words.
- The question must make sense on its own, without seeing the passage (name the subject; no "this paper", "the author").
- Write it in the passage's language.

Reply with one line of JSON only: {"question": "...", "phrase": "..."}
"phrase" is 3 to 8 consecutive words copied exactly from the passage, from the part that holds the answer.`;

/** Reads the model's reply into a case, or null when it's unusable. */
export function parseQuestionReply(reply: string, passage: CandidatePassage): EvalCase | null {
  const json = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    const question = typeof parsed.question === "string" ? parsed.question.trim() : "";
    const phrase = typeof parsed.phrase === "string" ? parsed.phrase.trim().replace(/^["']|["'.,;:]$/g, "") : "";
    if (question.length < 10 || !question.endsWith("?")) return null;
    // The phrase must really be in the passage, or no retrieval could hit it.
    const contains = phrase && normalize(passage.content).includes(normalize(phrase)) ? phrase : undefined;
    return { question, document: passage.documentName, ...(contains ? { contains } : {}) };
  } catch {
    return null;
  }
}

export const UNANSWERABLE_PROMPT = `You write test questions for a document search engine. Below is a catalogue of the documents it holds. Write questions that a user of this library might plausibly ask, but that NONE of these documents can answer.

Each question must ask for a specific fact the catalogue gives no sign of: a named product, person, price, date or figure from outside these documents (for example a later version, a competitor, a regulation, a city's statistics). Avoid questions about any subject a document's summary mentions, even loosely: a document about diffusion models CAN answer "how do diffusion models compare with GANs?", so that question is not allowed.

Reply with a JSON array of strings only, one question per item.`;

export function parseUnanswerableReply(reply: string): string[] {
  const json = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").match(/\[[\s\S]*\]/)?.[0];
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed)
      ? parsed.filter((q): q is string => typeof q === "string" && q.trim().length >= 10).map((q) => q.trim())
      : [];
  } catch {
    return [];
  }
}
