/**
 * Photos for chat, made small enough to send (CHAT_FILE_MAX_BYTES) and
 * stripped of what the camera hid in them: JPEG and WebP photos are always
 * drawn afresh as JPEG, which drops their EXIF data (where it was taken,
 * the phone). A PNG (often a screenshot of a report, where JPEG would blur
 * the text) is kept as it is unless it's too big. Anything else, and
 * anything the browser can't draw, is returned unchanged for the API to
 * judge.
 */
export async function shrinkImage(file: File, maxBytes: number, maxSide = 2400): Promise<File> {
  const photo = file.type === "image/jpeg" || file.type === "image/webp";
  const bigPng = file.type === "image/png" && file.size > maxBytes;
  if (!photo && !bigPng) return file;

  let bitmap: ImageBitmap;
  try {
    // Upright, as the phone meant it, before the orientation tag is dropped.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }
  const name = `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`;
  let side = Math.min(maxSide, Math.max(bitmap.width, bitmap.height));
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = side / Math.max(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      // JPEG has no transparency: a screenshot's clear parts become white.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", attempt < 2 ? 0.85 : 0.72),
      );
      if (blob && blob.size <= maxBytes) {
        return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
      }
      side = Math.round(side * 0.75);
    }
  } finally {
    bitmap.close();
  }
  return file;
}
