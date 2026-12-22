/** Puts the picture shown by `img` on the clipboard, as a PNG. */
export async function copyImage(img: HTMLImageElement): Promise<void> {
  // The promise goes into the ClipboardItem, so the write still counts as the user's click.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(img.currentSrc || img.src) })]);
}

/** Loaded again with CORS: a canvas that holds a picture from elsewhere without it cannot be read. */
async function toPng(src: string): Promise<Blob> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = src;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 300;   // an SVG may have no size of its own
  canvas.height = img.naturalHeight || 150;
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be read"))), "image/png"));
}
