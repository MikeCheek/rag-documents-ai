import { markActivity } from "@/lib/activity";
import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb, documentsTable, documentFilesTable, chunksTable } from "@/db";
import { isUuid } from "@/lib/utils";
import { serializeDocument } from "@/lib/rag/document-record";
import { hyphenVocabulary, joinHyphenated, rebuildSegments } from "@/lib/rag/document-text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Everything the Shelf's reader shows: the document, whether its original
 * file was kept (and so can be displayed/downloaded), and its text rebuilt
 * from its chunks, which every document has.
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  markActivity();
  if (!isUuid(params.id)) return NextResponse.json({ error: "Document not found" }, { status: 404 });
  try {
    const db = getDb();
    const [doc] = await db.select().from(documentsTable).where(eq(documentsTable.id, params.id));
    if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });

    const [[file], chunks] = await Promise.all([
      db
        .select({
          fileName: documentFilesTable.fileName,
          mimeType: documentFilesTable.mimeType,
          sizeBytes: documentFilesTable.sizeBytes,
        })
        .from(documentFilesTable)
        .where(eq(documentFilesTable.documentId, params.id)),
      db
        .select({
          chunkIndex: chunksTable.chunkIndex,
          content: chunksTable.content,
          pageStart: chunksTable.pageStart,
          pageEnd: chunksTable.pageEnd,
        })
        .from(chunksTable)
        .where(eq(chunksTable.documentId, params.id))
        .orderBy(asc(chunksTable.chunkIndex)),
    ]);

    return NextResponse.json({
      document: serializeDocument(doc),
      original: file ?? null,
      segments: readableSegments(chunks),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Failed to load document" }, { status: 500 });
  }
}

/**
 * The document's text for reading, with words the PDF split across lines
 * rejoined, judged against the whole document's words. Display only: the
 * stored passages keep their text as indexed.
 */
function readableSegments(chunks: Parameters<typeof rebuildSegments>[0]) {
  const segments = rebuildSegments(chunks);
  const vocabulary = hyphenVocabulary(segments.map((s) => s.text).join(" "));
  return segments.map((seg) => ({ ...seg, text: joinHyphenated(seg.text, vocabulary) }));
}
