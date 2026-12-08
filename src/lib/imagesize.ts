// Reads an image's width and height at build time, so an image shown whole (imageFit "whole")
// can reserve its exact shape before it downloads and never pushes the page around (layout shift).
// Reads only the file header (PNG, JPEG, GIF, WebP). Any failure returns null, and the image then
// renders without a reserved shape, as it did before, so a slow or missing image never breaks a build.
import fs from "node:fs";
import path from "node:path";
import { sized } from "./img";

export type Size = { w: number; h: number };
const cache = new Map<string, Promise<Size | null>>();

export function imageSize(src?: string | null): Promise<Size | null> {
  if (!src) return Promise.resolve(null);
  if (!cache.has(src)) cache.set(src, read(src).catch(() => null));
  return cache.get(src)!;
}

async function read(src: string): Promise<Size | null> {
  if (src.startsWith("/")) {
    const file = path.join(process.cwd(), "public", decodeURIComponent(src.split("?")[0]));
    return fs.existsSync(file) ? parse(new Uint8Array(fs.readFileSync(file))) : null;
  }
  // The 500px copy has the same shape and is a small download.
  const url = sized(src, 500).replace(/^\/\//, "https://");
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok || !res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < 512 * 1024) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); total += value.length;
    const size = parse(concat(chunks, total));
    if (size) { reader.cancel().catch(() => {}); return size; }
  }
  reader.cancel().catch(() => {});
  return parse(concat(chunks, total));
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function parse(b: Uint8Array): Size | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ok = (s: Size) => (s.w > 0 && s.h > 0 ? s : null);
  // PNG: IHDR width and height, big-endian, at bytes 16 and 20.
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return ok({ w: dv.getUint32(16), h: dv.getUint32(20) });
  // GIF: logical screen size, little-endian, at bytes 6 and 8.
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return ok({ w: dv.getUint16(6, true), h: dv.getUint16(8, true) });
  // WebP: RIFF....WEBP, then a VP8, VP8L or VP8X chunk.
  if (b.length >= 30 && dv.getUint32(0) === 0x52494646 && dv.getUint32(8) === 0x57454250) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === "VP8 ") return ok({ w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff });
    if (kind === "VP8L") { const v = dv.getUint32(21, true); return ok({ w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }); }
    if (kind === "VP8X") return ok({ w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) });
    return null;
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = dv.getUint16(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok({ w: dv.getUint16(i + 7), h: dv.getUint16(i + 5) });
      i += 2 + len;
    }
  }
  return null;
}
