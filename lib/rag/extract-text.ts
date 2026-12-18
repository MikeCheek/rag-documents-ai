// Extracts plain text from an uploaded file's raw bytes, based on its type.

// Postgres's text/UTF8 columns reject the null byte (0x00) outright, and it
// occasionally leaks into extracted text — most often from PDFs with
// unusual font/encoding tables. Other C0 control characters (besides
// tab/newline/carriage-return) are stripped too, since they're never
// meaningful prose and can trip up the same class of encoding issue.
function sanitizeExtractedText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/**
 * Plain-text formats read as they are: code, configuration, data and
 * markup files. Browsers send most of them with no type or a non-text one
 * (application/json, application/x-sh), so the extension decides.
 */
export const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "log", "rst", "tex",
  "json", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "conf", "xml", "html", "htm", "css", "scss",
  "py", "ipynb", "js", "mjs", "cjs", "ts", "tsx", "jsx", "java", "kt", "c", "h", "cpp", "hpp", "cc", "cs", "go", "rs",
  "rb", "php", "swift", "m", "r", "jl", "lua", "pl", "scala", "dart", "sql", "sh", "bash", "zsh", "ps1", "bat",
  "dockerfile", "makefile", "gradle", "vue", "svelte", "graphql", "proto",
]);

/** The extension that decides a file's format; "Dockerfile" and "Makefile" count as their own. */
export function fileExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (base === "dockerfile" || base === "makefile") return base;
  return base.includes(".") ? base.split(".").pop() ?? "" : "";
}

/** Whether bytes look like text: no NUL byte in the first 8 KB. */
export function looksLikeText(buffer: Buffer): boolean {
  return !buffer.subarray(0, 8192).includes(0);
}

export type ExtractedText = {
  text: string;
  /** One entry per page, in order — only for paged formats (PDF). */
  pages: string[] | null;
};

/** Rejoins words hyphenated across a line break ("exam-\nple" -> "example"). */
function dehyphenate(text: string): string {
  return text.replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2");
}

export async function extractText(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ExtractedText> {
  const ext = fileExtension(fileName);

  if (ext === "pdf" || mimeType === "application/pdf") {
    // unpdf is a serverless build of current pdf.js. (pdf-parse, used
    // before, bundles pdf.js 1.10 from 2017, which fails to open even
    // ordinary PDFs with "bad XRef entry".)
    const { getDocumentProxy, extractTextItems } = await import("unpdf");
    const { pageTextWithTables } = await import("./pdf-tables");
    // Copied into a fresh array: pdf.js takes ownership of (and detaches)
    // the buffer it's given.
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    try {
      // The same text unpdf's extractText gives, except that tables come
      // out as "| a | b |" rows (lib/rag/pdf-tables.ts).
      const { items } = await extractTextItems(pdf);
      const rawPages = items.map((pageItems) => pageTextWithTables(pageItems));
      const pages = rawPages.map((p) => sanitizeExtractedText(dehyphenate(p)));
      // Pages without a text layer (scans) come back empty here; the
      // ingestion job OCRs them (lib/rag/ocr.ts).
      const text = pages.join("\n\n");
      return { text, pages };
    } finally {
      // Frees the document and its worker-side resources.
      await pdf.loadingTask.destroy();
    }
  }

  let text: string;
  if (
    ext === "docx" ||
    mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ buffer });
    text = result.value;
  } else if (ext === "xlsx" || mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    const { spreadsheetToText } = await import("./spreadsheet");
    text = await spreadsheetToText(buffer);
  } else if (TEXT_EXTENSIONS.has(ext) || mimeType.startsWith("text/") || mimeType === "application/json") {
    if (!looksLikeText(buffer)) throw new Error(`"${fileName}" isn't a text file.`);
    text = buffer.toString("utf-8");
  } else {
    throw new Error(
      `Unsupported file type "${ext || mimeType}". Supported: PDF, DOCX, XLSX, and text files (TXT, MD, CSV, code, JSON, YAML…).`
    );
  }

  return { text: sanitizeExtractedText(text), pages: null };
}

export function isSupportedFile(fileName: string, mimeType: string): boolean {
  const ext = fileExtension(fileName);
  return (
    ["pdf", "docx", "xlsx"].includes(ext) ||
    TEXT_EXTENSIONS.has(ext) ||
    mimeType === "application/json" ||
    mimeType === "application/pdf" ||
    mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mimeType.startsWith("text/")
  );
}
