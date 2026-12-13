import { createCanvas } from "@napi-rs/canvas";

/** Render a scanned-page fixture with a font available on CI and Windows. */
export function scannedPage(lines: string[]) {
  const width = 1224;
  const height = 1584;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "black";
  ctx.font = '48px "DejaVu Sans", Arial, sans-serif';
  lines.forEach((line, index) => ctx.fillText(line, 120, 200 + index * 80));

  const { data } = ctx.getImageData(120, 145, width - 120, lines.length * 80);
  if (!data.some((value, index) => index % 4 === 0 && value < 128)) {
    throw new Error("The scanned-page fixture is blank. Install DejaVu Sans or Arial.");
  }
  return { jpeg: canvas.toBuffer("image/jpeg"), width, height };
}
