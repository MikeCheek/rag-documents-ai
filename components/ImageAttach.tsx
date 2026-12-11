"use client";

// Attaching an image to a chat question. The server has a vision model
// describe it (lib/rag/vision.ts); the answer comes from the usual model.

import { useRef } from "react";
import { ImagePlus, Image as ImageIcon, X } from "lucide-react";

export type PendingImage = { name: string; mimeType: string; dataUrl: string };

const ACCEPT = "image/png,image/jpeg,image/webp";
const MAX_SIDE = 2048;
const RESIZE_OVER_BYTES = 3 * 1024 * 1024;

/**
 * Reads an image for sending. Phone photos (often 4,000 px and 5+ MB) are
 * scaled down to 2,048 px on the longest side: vision models work at about
 * that size anyway, and it keeps the request small.
 */
export async function readImageFile(file: File): Promise<PendingImage | string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return "Attach a PNG, JPG or WebP image.";
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const name = file.name || "pasted-image.png";
  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = dataUrl;
  });
  if (!img) return "This image couldn't be read.";
  const longest = Math.max(img.naturalWidth, img.naturalHeight);
  if (longest <= MAX_SIDE && file.size <= RESIZE_OVER_BYTES) return { name, mimeType: file.type, dataUrl };

  const scale = Math.min(1, MAX_SIDE / longest);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { name: name.replace(/\.\w+$/, "") + ".jpg", mimeType: "image/jpeg", dataUrl: canvas.toDataURL("image/jpeg", 0.85) };
}

export function AttachImageButton({
  disabled,
  onPick,
  onError,
}: {
  disabled?: boolean;
  onPick: (image: PendingImage) => void;
  onError: (message: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        className="flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-full text-paper-400 hover:text-paper-200 hover:bg-ink-700 disabled:opacity-40 transition-colors shrink-0"
        aria-label="Attach an image"
        title="Attach an image"
      >
        <ImagePlus size={17} />
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          const result = await readImageFile(file);
          if (typeof result === "string") onError(result);
          else onPick(result);
        }}
      />
    </>
  );
}

/** The image waiting in the composer, with a button to remove it. */
export function PendingImageChip({ image, onRemove }: { image: PendingImage; onRemove: () => void }) {
  return (
    <div className="mb-1.5 flex items-center gap-2 self-start rounded-xl border border-ink-600 bg-ink-900/60 p-1 pr-2 max-w-full">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image.dataUrl} alt="" className="h-10 w-10 rounded-lg object-cover shrink-0" />
      <span className="text-xs text-paper-300 truncate">{image.name}</span>
      <button
        type="button"
        onClick={onRemove}
        className="p-1 rounded-full text-paper-400 hover:text-paper-200 hover:bg-ink-700 transition-colors shrink-0"
        aria-label="Remove image"
      >
        <X size={13} />
      </button>
    </div>
  );
}

/** The image sent with a question, in the chat. Its description is the tooltip. */
export function SentImageChip({ name, description, previewUrl }: { name: string; description?: string; previewUrl?: string }) {
  return (
    <div
      className="flex items-center gap-1.5 mb-1 mr-1 max-w-[75%] text-[11px] text-paper-400"
      title={description ? `What the vision model saw:\n${description}` : name}
    >
      {previewUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={previewUrl} alt={name} className="h-16 w-16 rounded-lg object-cover border border-ink-600" />
      ) : (
        <>
          <ImageIcon size={12} className="shrink-0" />
          <span className="truncate">{name}</span>
        </>
      )}
    </div>
  );
}
