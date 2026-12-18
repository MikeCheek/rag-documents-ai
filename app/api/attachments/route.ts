import { NextRequest, NextResponse } from "next/server";
import { markActivity } from "@/lib/activity";
import { extractText, isSupportedFile } from "@/lib/rag/extract-text";
import { MAX_UPLOAD_BYTES } from "@/lib/rag/add-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reads the text of a file attached to a chat question: multipart `file`
 * -> { name, mimeType, text, chars, pages }. Nothing is stored here; the
 * text travels with the question (lib/rag/attachments.ts). A scanned PDF
 * has no text to read: add it to the Shelf, which runs OCR.
 */
export async function POST(req: NextRequest) {
  markActivity();
  let file: File | null = null;
  try {
    const form = await req.formData();
    const value = form.get("file");
    file = value instanceof File ? value : null;
  } catch {
    return NextResponse.json({ error: "Expected a file upload." }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: "No file was attached." }, { status: 400 });
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: `"${file.name}" is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` }, { status: 413 });
  }
  if (!isSupportedFile(file.name, file.type)) {
    return NextResponse.json(
      { error: `"${file.name}" can't be read. Attach PDF, Word, Excel, or text and code files.` },
      { status: 415 }
    );
  }
  try {
    const { text, pages } = await extractText(Buffer.from(await file.arrayBuffer()), file.name, file.type);
    if (!text.trim()) {
      return NextResponse.json(
        { error: `No text was found in "${file.name}". If it's a scan, add it to the Shelf instead: the Shelf reads scans.` },
        { status: 422 }
      );
    }
    return NextResponse.json({ name: file.name, mimeType: file.type, text, chars: text.length, pages: pages?.length ?? null });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "The file couldn't be read." }, { status: 422 });
  }
}
