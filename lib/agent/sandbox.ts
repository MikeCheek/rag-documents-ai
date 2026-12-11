// The run_python tool: Python the agent writes, run in the sandbox
// container (sandbox/, docker-compose.yml), which has no internet and tight
// limits. Offered only when SANDBOX_URL is set (Docker sets it).
//
// Shelf documents the model names are sent along as files in data/: the
// original file when it was kept (a CSV stays a CSV), otherwise the text
// rebuilt from its passages. Figures matplotlib draws come back as PNGs,
// shown to the user under the answer; the model only gets their count.

import { asc, eq } from "drizzle-orm";
import { getDb, chunksTable, documentFilesTable, documentsTable } from "@/db";
import { rebuildSegments } from "@/lib/rag/document-text";

export const RUN_PYTHON_TIMEOUT_S = 30;
const MAX_FILES = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_CODE_CHARS = 20_000;

export function sandboxUrl(): string | null {
  return process.env.SANDBOX_URL?.trim().replace(/\/+$/, "") || null;
}

export type SandboxFile = { name: string; base64?: string; text?: string };

export type SandboxRun = {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** PNG images, base64. */
  figures: string[];
  files: string[];
};

/** A Shelf document as a file for the sandbox. */
export async function documentAsFile(documentId: string): Promise<SandboxFile> {
  const db = getDb();
  const [doc] = await db.select({ name: documentsTable.name }).from(documentsTable).where(eq(documentsTable.id, documentId));
  if (!doc) throw new Error("Document not found.");
  const [file] = await db
    .select({ fileName: documentFilesTable.fileName, sizeBytes: documentFilesTable.sizeBytes, data: documentFilesTable.data })
    .from(documentFilesTable)
    .where(eq(documentFilesTable.documentId, documentId));
  if (file && file.sizeBytes <= MAX_FILE_BYTES) {
    return { name: file.fileName, base64: Buffer.from(file.data).toString("base64") };
  }
  const chunks = await db
    .select({ chunkIndex: chunksTable.chunkIndex, content: chunksTable.content, pageStart: chunksTable.pageStart, pageEnd: chunksTable.pageEnd })
    .from(chunksTable)
    .where(eq(chunksTable.documentId, documentId))
    .orderBy(asc(chunksTable.chunkIndex));
  const text = rebuildSegments(chunks).map((s) => s.text).join("");
  // Its text, under its own name with a .txt ending unless it's already text.
  const name = /\.(csv|txt|md|markdown|tsv|json)$/i.test(doc.name) ? doc.name : `${doc.name.replace(/\.[^.]+$/, "")}.txt`;
  return { name, text: text.slice(0, MAX_FILE_BYTES) };
}

/** Runs code in the sandbox. Throws if it isn't reachable. */
export async function runInSandbox(code: string, files: SandboxFile[], signal?: AbortSignal): Promise<SandboxRun> {
  const url = sandboxUrl();
  if (!url) throw new Error("The Python sandbox isn't set up (SANDBOX_URL).");
  if (!code.trim()) throw new Error("code is required");
  if (code.length > MAX_CODE_CHARS) throw new Error(`The code is too long (max ${MAX_CODE_CHARS} characters).`);
  const res = await fetch(`${url}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, files: files.slice(0, MAX_FILES), timeout: RUN_PYTHON_TIMEOUT_S }),
    signal: signal ?? AbortSignal.timeout((RUN_PYTHON_TIMEOUT_S + 60) * 1000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `The sandbox answered ${res.status}.`);
  return json as SandboxRun;
}

/** What the model sees of a run: the output, and how many figures were drawn. */
export function runForModel(run: SandboxRun) {
  return {
    exitCode: run.exitCode,
    ...(run.timedOut ? { timedOut: `Stopped after ${RUN_PYTHON_TIMEOUT_S} s.` } : {}),
    stdout: run.stdout || "(nothing printed)",
    ...(run.stderr.trim() ? { stderr: run.stderr } : {}),
    ...(run.files.length ? { files: run.files.map((f) => `data/${f}`) } : {}),
    figures: run.figures.length
      ? `${run.figures.length} figure(s) drawn; the user sees them under your answer as Figure 1${run.figures.length > 1 ? `-${run.figures.length}` : ""} (numbered across all runs this turn).`
      : "none",
  };
}
