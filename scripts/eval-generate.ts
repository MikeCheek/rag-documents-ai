// Writes eval/questions.json from your own documents: for each of a spread
// of passages, the LLM writes a question that passage answers (and names a
// phrase of it), plus a few questions none of your documents answer. Then
//
//   npm run eval -- --check
//
// measures retrieval and the retrieval check on them.
//
//   npm run eval:generate                       # 40 questions + 8 unanswerable
//   npm run eval:generate -- --count 60 --unanswerable 10 --seed 7
//   npm run eval:generate -- --force            # replace an existing file
//   npm run eval:generate -- --redo-unanswerable  # keep its answerable questions, rewrite the rest
//
// Uses the model from your settings (local or OpenRouter): one call per
// question, plus one for the unanswerable ones. Read the file afterwards:
// a generated question can be vague or answered by several passages, and
// is worth deleting or fixing.

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { config } from "dotenv";

config({ path: ".env.local" });
config();

function option(args: string[], name: string, fallback: number): number {
  const i = args.indexOf(`--${name}`);
  const value = i === -1 ? NaN : Number(args[i + 1]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

async function main() {
  const args = process.argv.slice(2);
  const count = option(args, "count", 40);
  const unanswerableCount = option(args, "unanswerable", 8);
  const seed = option(args, "seed", 1);
  const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? "eval/questions.json";

  const redoUnanswerable = args.includes("--redo-unanswerable");
  if (!args.includes("--force") && !redoUnanswerable) {
    const exists = await access(file).then(() => true, () => false);
    if (exists) {
      console.error(`${file} already exists. Pass --force to replace it, or give another path.`);
      process.exit(1);
    }
  }

  const { asc, eq } = await import("drizzle-orm");
  const { getDb, chunksTable, documentsTable } = await import("@/db");
  const { getSettings } = await import("@/lib/rag/settings");
  const { getLlmClient } = await import("@/lib/rag/clients");
  const { openrouterLimiter } = await import("@/lib/rag/rate-limiter");
  const gen = await import("@/lib/eval/generate");

  const settings = await getSettings();
  const client = getLlmClient(settings);
  const model = settings.localLlm?.model ?? settings.openrouterModel;
  const ask = async (system: string, user: string, maxTokens: number) => {
    if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
    const res = await client.chat.completions.create({
      model,
      temperature: 0.4,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    });
    return res.choices[0]?.message?.content ?? "";
  };

  const db = getDb();
  const rows = await db
    .select({ documentName: documentsTable.name, chunkIndex: chunksTable.chunkIndex, content: chunksTable.content })
    .from(chunksTable)
    .innerJoin(documentsTable, eq(chunksTable.documentId, documentsTable.id))
    .where(eq(documentsTable.status, "ready"))
    .orderBy(asc(documentsTable.name), asc(chunksTable.chunkIndex));

  const cases: import("@/lib/eval/score").EvalCase[] = [];
  if (redoUnanswerable) {
    const { validateCases } = await import("@/lib/eval/score");
    const existing = validateCases(JSON.parse(await readFile(file, "utf-8")));
    cases.push(...existing.filter((c) => !c.unanswerable));
    console.log(`Keeping ${cases.length} answerable question(s) from ${file}.`);
  }

  // A few spares, since some replies are unusable.
  const passages = redoUnanswerable ? [] : gen.pickPassages(rows, Math.ceil(count * 1.3), seed);
  if (!redoUnanswerable) console.log(`Writing up to ${count} questions from ${passages.length} passages with ${model}…`);

  let skipped = 0;
  for (const passage of passages) {
    if (cases.length >= count) break;
    try {
      const reply = await ask(gen.QUESTION_PROMPT, passage.content.slice(0, 3_000), 600);
      const c = gen.parseQuestionReply(reply, passage);
      if (c) {
        cases.push(c);
        process.stdout.write(`\r  ${cases.length}/${count}`);
      } else skipped++;
    } catch (err) {
      skipped++;
      console.error(`\n  ${passage.documentName}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (!redoUnanswerable) console.log(`\n  ${cases.length} written, ${skipped} skipped (unusable reply).`);

  if (unanswerableCount > 0) {
    const docs = await db
      .select({ name: documentsTable.name, summary: documentsTable.summary })
      .from(documentsTable)
      .where(eq(documentsTable.status, "ready"));
    const catalogue = docs.map((d) => `- ${d.name}${d.summary ? `: ${d.summary}` : ""}`).join("\n").slice(0, 12_000);
    try {
      const reply = await ask(gen.UNANSWERABLE_PROMPT, `${catalogue}\n\nWrite ${unanswerableCount} questions.`, 1_200);
      const questions = gen.parseUnanswerableReply(reply).slice(0, unanswerableCount);
      for (const question of questions) cases.push({ question, document: "", unanswerable: true });
      console.log(`  ${questions.length} unanswerable question(s).`);
    } catch (err) {
      console.error(`  Unanswerable questions failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  await mkdir("eval", { recursive: true });
  await writeFile(file, JSON.stringify(cases, null, 2) + "\n", "utf-8");
  console.log(`Saved ${cases.length} case(s) to ${file}. Look them over, then run: npm run eval -- --check`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
