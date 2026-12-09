import { NextRequest, NextResponse } from "next/server";
import { importWebDocument, WebImportError } from "@/lib/web/import";
import { serializeDocument } from "@/lib/rag/document-record";
import { describeError } from "@/lib/db-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * "Add to shelf" for a web source: { url, title?, expectPdf? } -> { document, alreadyOnShelf }.
 * For a result with a PDF behind it, the client sends the PDF's URL and
 * expectPdf, so the PDF is added rather than the page.
 * The download and text extraction happen here; chunking and embedding run
 * in the background worker, as for an upload, and the Shelf shows progress.
 */
export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  const url = typeof body?.url === "string" ? body.url : "";
  if (!url) return NextResponse.json({ error: "url is required" }, { status: 400 });
  const title = typeof body?.title === "string" ? body.title.slice(0, 300) : null;
  const expectPdf = body?.expectPdf === true;

  try {
    const { document, alreadyOnShelf } = await importWebDocument(url, { hintTitle: title, expectPdf });
    return NextResponse.json({ document: serializeDocument(document), alreadyOnShelf });
  } catch (err) {
    if (err instanceof WebImportError) {
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    console.error("Web import failed:", err);
    return NextResponse.json({ error: describeError(err, "Couldn't add this page to the Shelf") }, { status: 500 });
  }
}
