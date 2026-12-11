import { markActivity } from "@/lib/activity";
import { NextRequest, NextResponse } from "next/server";
import { addUploadedFile } from "@/lib/rag/add-upload";
import { importWebDocument, WebImportError } from "@/lib/web/import";
import { describeError } from "@/lib/db-errors";
import { sharedUrl } from "@/lib/web/share";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Android's share sheet: with the app installed, "Share → Reading Room"
 * posts here (the share_target in app/manifest.ts). Files are added like
 * uploads; a link is added like "Add to shelf" on a web source. Then the
 * Shelf opens, where the new documents show their progress.
 */
export async function POST(req: NextRequest) {
  markActivity();
  // A relative address: behind Docker and Tailscale, req.url's host is the
  // container's own (0.0.0.0), not the one the phone used.
  const back = (params: Record<string, string>) =>
    new NextResponse(null, { status: 303, headers: { Location: `/shelf?${new URLSearchParams(params)}` } });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return back({ shareError: "Nothing was shared." });
  }
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  const title = (form.get("title") as string | null)?.slice(0, 300) || null;

  let added = 0;
  const errors: string[] = [];
  for (const file of files) {
    const result = await addUploadedFile(file);
    if (result.ok) added++;
    else errors.push(result.error);
  }

  if (files.length === 0) {
    const url = sharedUrl(form.get("url") as string | null, form.get("text") as string | null);
    if (!url) return back({ shareError: "Share a file or a link to add it to the Shelf." });
    try {
      const { alreadyOnShelf } = await importWebDocument(url, { hintTitle: title });
      if (alreadyOnShelf) return back({ shareError: "That page is already on your Shelf." });
      added++;
    } catch (err) {
      errors.push(err instanceof WebImportError ? err.message : describeError(err, "Couldn't add this page"));
    }
  }

  return back({ shared: String(added), ...(errors.length ? { shareError: errors.join(" ") } : {}) });
}
