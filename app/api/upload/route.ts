import { markActivity } from "@/lib/activity";
import { NextRequest } from "next/server";
import { createEventStream } from "@/lib/stream";
import { describeError } from "@/lib/db-errors";
import { serializeDocument as serializeDoc } from "@/lib/rag/document-record";
import { addUploadedFile } from "@/lib/rag/add-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  markActivity();
  const { stream, send, close } = createEventStream();

  (async () => {
    try {
      const formData = await req.formData();
      const files = formData.getAll("files").filter((f): f is File => f instanceof File);

      if (files.length === 0) {
        send({ type: "error", message: "No files were uploaded." });
        close();
        return;
      }

      for (const file of files) {
        send({ type: "stage", stage: "reading", detail: file.name });
        const result = await addUploadedFile(file, (doc) => send({ type: "document", document: serializeDoc(doc) }));
        if (!result.ok) {
          if ("document" in result) send({ type: "document", document: serializeDoc(result.document) });
          else send({ type: "error", message: result.error });
        }
      }

      send({ type: "done" });
    } catch (err: any) {
      console.error("Upload route failed:", err);
      send({ type: "error", message: describeError(err, "Upload failed") });
    } finally {
      close();
    }
  })();

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
