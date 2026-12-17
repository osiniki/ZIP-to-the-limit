// "Unpack" already-compressed parts of a file (Deflate inside Zip, gzip, PNG,
// PDF and other zlib streams) so the strong compressors can see the real data.
// preflate stores a tiny diff for each stream, so the exact original bytes
// (not just equivalent data) are rebuilt on restore.
import { Inflate } from "fflate";

const MIN = 32; // smaller streams are not worth it
const td = new TextDecoder();

function putV(a, n) { while (n >= 128) { a.push((n % 128) | 128); n = Math.floor(n / 128); } a.push(n); }
function getV(u8, o) { let n = 0, mul = 1, b, k = 0; do { if (o >= u8.length || k++ > 7) throw new Error("The restore data is damaged"); b = u8[o++]; n += (b & 127) * mul; mul *= 128; } while (b & 128); return [n, o]; }

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(u8, c = -1) { for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return c; }

// does a valid Deflate stream seem to start here? (cheap check before preflate)
function plausible(u8, o) {
  const b = u8[o] >> 1 & 3; // block type
  if (b === 3) return false;
  if (b === 0) { // stored block: LEN and NLEN must match
    if (o + 5 > u8.length) return false;
    if ((u8[o + 1] ^ u8[o + 3]) !== 255 || (u8[o + 2] ^ u8[o + 4]) !== 255) return false;
  }
  let ok = true;
  try {
    const inf = new Inflate(() => {});
    for (const n of [64, 4096]) {
      const end = Math.min(u8.length, o + n);
      inf.push(u8.subarray(o + (n === 64 ? 0 : 64), end), end === u8.length);
      if (end === u8.length) break;
    }
  } catch { ok = false; }
  return ok;
}

function zipEntries(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (p === 0xffffffff || n === 0xffff) return null;
  const out = [];
  for (let k = 0; k < n; k++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) return null;
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    p += 46 + nl + el + cl;
    if (lho + 30 > u8.length || dv.getUint32(lho, true) !== 0x04034b50) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    if ((method === 8 || method === 0) && !(flags & 1) && csize !== 0xffffffff && start + csize <= u8.length) out.push({ off: start, len: csize, method });
  }
  return out;
}

function gzipStarts(u8) {
  const s = [];
  let p = 0;
  while (p + 18 < u8.length && u8[p] === 0x1f && u8[p + 1] === 0x8b && u8[p + 2] === 8) {
    const f = u8[p + 3]; let o = p + 10;
    if (f & 4) o += 2 + (u8[o] | (u8[o + 1] << 8));
    if (f & 8) { while (o < u8.length && u8[o]) o++; o++; }
    if (f & 16) { while (o < u8.length && u8[o]) o++; o++; }
    if (f & 2) o += 2;
    if (o >= u8.length) break;
    s.push(o);
    break; // further members are found by the generic scan after this one
  }
  return s;
}

function pngRuns(u8) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (u8[i] !== sig[i]) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const runs = []; let p = 8, cur = null;
  while (p + 12 <= u8.length) {
    const len = dv.getUint32(p), type = dv.getUint32(p + 4);
    if (p + 12 + len > u8.length) break;
    if (type === 0x49444154) { // IDAT
      if (!cur) { cur = { off: p, chunks: [] }; runs.push(cur); }
      cur.chunks.push(len); cur.end = p + 12 + len;
    } else cur = null;
    p += 12 + len;
  }
  return runs;
}

// Scanning every byte for hidden streams is slow and finds false starts in
// program files, so only do it for formats that are made of such streams.
function scanWorthIt(u8) {
  if (u8.length < 16) return false;
  if (u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) return true; // %PDF
  if (u8[0] === 0x1f && u8[1] === 0x8b) return true; // gzip
  if ((u8[0] & 15) === 8 && ((u8[0] << 8) | u8[1]) % 31 === 0) return true; // zlib
  if (u8[0] === 0x43 && u8[1] === 0x57 && u8[2] === 0x53) return true; // compressed SWF
  return false;
}

// PDF: "stream" + EOL right before p
function afterStream(u8, p) {
  let q = p - 1; if (u8[q] === 10) q--; if (u8[q] === 13) q--;
  return q >= 5 && u8[q] === 0x6d && u8[q - 1] === 0x61 && u8[q - 2] === 0x65 && u8[q - 3] === 0x72 && u8[q - 4] === 0x74 && u8[q - 5] === 0x73;
}
function findEndstream(u8, p) {
  const k = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // endstream
  for (let i = p; i + 9 <= u8.length; i++) {
    let ok = true; for (let j = 0; j < 9; j++) if (u8[i + j] !== k[j]) { ok = false; break; }
    if (ok) { let e = i; if (u8[e - 1] === 10) e--; if (u8[e - 1] === 13) e--; return e; }
  }
  return -1;
}
const isJpeg = (u) => u.length > 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff;
// JPEG inside a Zip: store it with brunsli (about 20% smaller, exact)
function jpegPack(jpeg, raw) {
  if (!jpeg || !isJpeg(raw)) return null;
  try {
    const b = jpeg.c(raw), back = jpeg.d(b);
    if (back.length !== raw.length) return null;
    for (let i = 0; i < raw.length; i++) if (back[i] !== raw[i]) return null;
    return b.length < raw.length ? b : null;
  } catch { return null; }
}

// kinds: 0 Deflate, 1 PNG IDAT run, 2 stored JPEG (brunsli), 3 Deflate whose content is a JPEG (brunsli)
export function unpack(u8, pf, onProgress = () => {}, jpeg = null) {
  const regions = []; // { off, len, kind, raw, diff, extra:[] }
  let tried = 0;
  const tryDeflate = (off, maxLen) => {
    if (maxLen < MIN || !plausible(u8, off)) return null;
    tried++;
    const r = pf.decode(u8.subarray(off, off + maxLen));
    if (!r || r.used < MIN) return null;
    return r;
  };
  const z = zipEntries(u8);
  if (z && z.length) {
    let i = 0;
    for (const e of z.sort((a, b) => a.off - b.off)) {
      const data = u8.subarray(e.off, e.off + e.len);
      if (e.method === 0) {
        const b = jpegPack(jpeg, data);
        if (b) regions.push({ off: e.off, len: e.len, kind: 2, raw: b, diff: new Uint8Array(0) });
      } else {
        const r = e.len >= MIN ? pf.decode(data) : null;
        if (r && r.used === e.len) {
          const b = jpegPack(jpeg, r.raw);
          regions.push({ off: e.off, len: e.len, kind: b ? 3 : 0, raw: b || r.raw, diff: r.diff });
        }
      }
      onProgress(++i / z.length);
    }
  } else {
    const png = pngRuns(u8);
    if (png) {
      for (const run of png) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const parts = []; let p = run.off, okCrc = true;
        for (const len of run.chunks) {
          const data = u8.subarray(p + 8, p + 8 + len);
          if ((crc32(u8.subarray(p + 4, p + 8 + len)) ^ -1) >>> 0 !== dv.getUint32(p + 8 + len)) okCrc = false;
          parts.push(data); p += 12 + len;
        }
        if (!okCrc) continue;
        const zl = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
        let w = 0; for (const x of parts) { zl.set(x, w); w += x.length; }
        if (zl.length < 8 || (zl[0] & 15) !== 8 || ((zl[0] << 8) | zl[1]) % 31) continue;
        const r = pf.decode(zl.subarray(2));
        if (!r || r.used !== zl.length - 6) continue;
        regions.push({ off: run.off, len: run.end - run.off, kind: 1, raw: r.raw, diff: r.diff,
          extra: { head: zl.subarray(0, 2), tail: zl.subarray(zl.length - 4), chunks: run.chunks } });
      }
      onProgress(1);
    } else if (scanWorthIt(u8)) {
      // gzip header at the start, then any zlib/raw streams found by scanning
      let p = 0;
      const starts = new Set(gzipStarts(u8));
      const step = Math.max(1, Math.floor(u8.length / 100));
      let nextReport = step;
      const pdf = u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46;
      while (p < u8.length - MIN) {
        let r = null, off = -1;
        if (pdf && jpeg && u8[p] === 0xff && u8[p + 1] === 0xd8 && u8[p + 2] === 0xff && afterStream(u8, p)) {
          const e = findEndstream(u8, p);
          const b = e > p ? jpegPack(jpeg, u8.subarray(p, e)) : null;
          if (b) { regions.push({ off: p, len: e - p, kind: 2, raw: b, diff: new Uint8Array(0) }); p = e; continue; }
        }
        if (starts.has(p)) { off = p; r = tryDeflate(p, u8.length - p); }
        else if ((u8[p] & 15) === 8 && (u8[p] >> 4) <= 7 && !(u8[p + 1] & 32) && ((u8[p] << 8) | u8[p + 1]) % 31 === 0) {
          off = p + 2; r = tryDeflate(off, u8.length - off);
        } else if (u8[p] === 0x1f && u8[p + 1] === 0x8b && u8[p + 2] === 8 && p > 0) {
          const g = gzipStarts(u8.subarray(p)); if (g.length) { off = p + g[0]; r = tryDeflate(off, u8.length - off); }
        }
        if (r) { regions.push({ off, len: r.used, kind: 0, raw: r.raw, diff: r.diff }); p = off + r.used; }
        else p++;
        if (p >= nextReport) { onProgress(p / u8.length); nextReport = p + step; }
        if (tried > 20000) break;
      }
      onProgress(1);
    }
  }
  if (!regions.length) return null;
  // layout: "DFL1" varint n, per region (off, len, kind, rawLen, diffLen, extra), varint skelLen, skeleton, diffs, raws
  const h = [0x44, 0x46, 0x4c, 0x31];
  putV(h, regions.length);
  let prev = 0, skelLen = 0, total = 0;
  for (const r of regions) {
    putV(h, r.off - prev); putV(h, r.len); h.push(r.kind); putV(h, r.raw.length); putV(h, r.diff.length);
    if (r.kind === 1) { h.push(...r.extra.head, ...r.extra.tail); putV(h, r.extra.chunks.length); for (const c of r.extra.chunks) putV(h, c); }
    skelLen += r.off - prev; prev = r.off + r.len;
  }
  skelLen += u8.length - prev;
  putV(h, skelLen);
  for (const r of regions) total += r.raw.length + r.diff.length;
  const out = new Uint8Array(h.length + skelLen + total);
  out.set(h, 0); let w = h.length; prev = 0;
  for (const r of regions) { out.set(u8.subarray(prev, r.off), w); w += r.off - prev; prev = r.off + r.len; }
  out.set(u8.subarray(prev), w); w += u8.length - prev;
  for (const r of regions) { out.set(r.diff, w); w += r.diff.length; }
  for (const r of regions) { out.set(r.raw, w); w += r.raw.length; }
  return { data: out, regions: regions.length, png: regions.some((r) => r.kind === 1), jpegs: regions.filter((r) => r.kind >= 2).length,
    zip: !!(z && z.length), entries: z ? z.length : 0,
    packed: regions.reduce((s, r) => s + r.len, 0), unpacked: regions.reduce((s, r) => s + r.raw.length, 0) };
}

// expect: the restored size when known (0 = unknown); checked before any
// large allocation, so a damaged or crafted file cannot ask for huge memory
export function repack(t, pf, onProgress = () => {}, jpeg = null, expect = 0) {
  if (t[0] !== 0x44 || t[1] !== 0x46 || t[2] !== 0x4c || t[3] !== 0x31) throw new Error("The restore data is damaged");
  let o = 4, n; [n, o] = getV(t, o);
  if (n > t.length) throw new Error("The restore data is damaged");
  const regs = []; let pos = 0;
  for (let i = 0; i < n; i++) {
    let gap, len, rl, dl; [gap, o] = getV(t, o); [len, o] = getV(t, o); const kind = t[o++]; [rl, o] = getV(t, o); [dl, o] = getV(t, o);
    const r = { off: pos + gap, len, kind, rl, dl };
    if (kind === 1) { r.head = t.subarray(o, o + 2); r.tail = t.subarray(o + 2, o + 6); o += 6; let k; [k, o] = getV(t, o); r.chunks = []; for (let j = 0; j < k; j++) { let c; [c, o] = getV(t, o); r.chunks.push(c); } }
    regs.push(r); pos = r.off + len;
  }
  let skelLen; [skelLen, o] = getV(t, o);
  const total = skelLen + regs.reduce((s, r) => s + r.len, 0);
  const bad = o + skelLen + regs.reduce((s, r) => s + r.dl + r.rl, 0) > t.length || (expect && total !== expect) || total > 2 ** 32 ||
    regs.some((r) => r.off + r.len > total);
  if (bad) throw new Error("The restore data is damaged");
  const skel = t.subarray(o, o + skelLen); o += skelLen;
  let dp = o, rp = o + regs.reduce((s, r) => s + r.dl, 0);
  const out = new Uint8Array(total);
  let w = 0, sp = 0, prev = 0, i = 0;
  for (const r of regs) {
    const gap = r.off - prev;
    out.set(skel.subarray(sp, sp + gap), w); w += gap; sp += gap;
    const diff = t.subarray(dp, dp + r.dl); let raw = t.subarray(rp, rp + r.rl); dp += r.dl; rp += r.rl;
    if (r.kind >= 2) { if (!jpeg) throw new Error("Could not load the JPEG restorer"); raw = jpeg.d(raw); }
    if (r.kind === 2) {
      if (raw.length !== r.len) throw new Error("A JPEG has the wrong length");
      out.set(raw, w); w += raw.length; prev = r.off + r.len; onProgress(++i / regs.length); continue;
    }
    const def = pf.reencode(diff, raw);
    if (!def) throw new Error("Could not rebuild a compressed part");
    if (r.kind === 0 || r.kind === 3) { if (def.length !== r.len) throw new Error("A compressed part has the wrong length"); out.set(def, w); w += def.length; }
    else {
      const zl = new Uint8Array(def.length + 6); zl.set(r.head, 0); zl.set(def, 2); zl.set(r.tail, 2 + def.length);
      let zp = 0;
      for (const len of r.chunks) {
        if (len > zl.length - zp) throw new Error("Could not rebuild the PNG");
        const c = new Uint8Array(12 + len), dv = new DataView(c.buffer);
        dv.setUint32(0, len); c.set([73, 68, 65, 84], 4); c.set(zl.subarray(zp, zp + len), 8); zp += len;
        dv.setUint32(8 + len, (crc32(c.subarray(4, 8 + len)) ^ -1) >>> 0);
        out.set(c, w); w += c.length;
      }
      if (zp !== zl.length) throw new Error("Could not rebuild the PNG");
    }
    prev = r.off + r.len; onProgress(++i / regs.length);
  }
  out.set(skel.subarray(sp), w);
  return out;
}
