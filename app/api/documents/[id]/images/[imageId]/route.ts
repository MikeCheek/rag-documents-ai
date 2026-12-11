import { and, eq } from "drizzle-orm";
import { getDb, documentImagesTable } from "@/db";
import { isUuid } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** An image found inside a document (lib/rag/document-images.ts), as shown in answers. */
export async function GET(_req: Request, { params }: { params: { id: string; imageId: string } }) {
  if (!isUuid(params.id) || !isUuid(params.imageId)) return new Response("Not found", { status: 404 });
  const [image] = await getDb()
    .select({ data: documentImagesTable.data, mimeType: documentImagesTable.mimeType })
    .from(documentImagesTable)
    .where(and(eq(documentImagesTable.id, params.imageId), eq(documentImagesTable.documentId, params.id)));
  if (!image) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.mimeType,
      "Content-Length": String(image.data.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "private, max-age=86400, immutable",
    },
  });
}
