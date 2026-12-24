const toBlob = (c: HTMLCanvasElement, type: string, q: number) => new Promise<Blob | null>(ok => c.toBlob(ok, type, q));
const toDataUrl = (b: Blob) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(r.result as string);
  r.onerror = () => fail(r.error);
  r.readAsDataURL(b);
});

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';

/** 上傳前在瀏覽器縮到 1920×1080 以內、壓到 maxBytes 以下，回傳 data URL；手機原圖也能直接選 */
export async function shrinkImage(file: File, maxBytes: number): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error('這個檔案打不開，請用 PNG、JPG 或 WebP 圖片'); });
  const fit = Math.min(1, 1920 / img.width, 1080 / img.height);
  if (fit === 1 && file.size <= maxBytes && IMAGE_ACCEPT.split(',').includes(file.type)) return toDataUrl(file);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  // Safari 存不出 WebP，會悄悄變成 PNG；這時改用 JPG
  const type = (await toBlob(canvas, 'image/webp', 0.8))?.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  for (const size of [1, 0.8, 0.6]) {
    canvas.width = Math.round(img.width * fit * size);
    canvas.height = Math.round(img.height * fit * size);
    const g = canvas.getContext('2d')!;
    // JPG 沒有透明，先鋪白底
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height); }
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.85, 0.75, 0.6, 0.5]) {
      const b = await toBlob(canvas, type, q);
      if (b && b.size <= maxBytes) return toDataUrl(b);
    }
  }
  throw new Error('這張圖片壓縮後還是太大，請換一張');
}
