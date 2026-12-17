// MINZ core: container format, zip "precomp" transform, best-of compression.
import * as fflate from "fflate";
import * as pako2 from "pako";
import pako1 from "pako1";
// pako1 = classic zlib output (most zip tools), pako2 = Chromium-zlib output
const ZLIBS = [pako1, pako2];

export const METHODS = {
  0: { id: "store", label: "無圧縮" },
  1: { id: "deflate", label: "Deflate (Zip同等) レベル9" },
  2: { id: "brotli", label: "Brotli 品質11" },
  3: { id: "zstd", label: "Zstandard レベル22" },
  4: { id: "xz", label: "XZ (LZMA2) 最高設定" },
  5: { id: "ppmd", label: "PPMd 最高設定" },
};
const te = new TextEncoder(), td = new TextDecoder();

export async function sha256(u8) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", u8));
}
export const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
function eq(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---------- container ----------
// v2: "MNZ" 0x02 | method | flags<<4 | varint nameLen | name | varint size | sha256(32) | payload
// v1 (read only): "MNZ" 0x01 | method | flags | u16 nameLen | name | u64 size | sha256 | payload
function putVarint(arr, n) { while (n >= 128) { arr.push((n % 128) | 128); n = Math.floor(n / 128); } arr.push(n); }
function getVarint(u8, o) { let n = 0, mul = 1, b; do { b = u8[o++]; n += (b & 127) * mul; mul *= 128; } while (b & 128); return [n, o]; }
export function packContainer({ method, flags, name, size, hash, payload }) {
  const nb = te.encode(name).subarray(0, 65535);
  const h = [0x4d, 0x4e, 0x5a, 0x02, method | (flags << 4)];
  putVarint(h, nb.length);
  const h2 = []; putVarint(h2, size);
  const out = new Uint8Array(h.length + nb.length + h2.length + 32 + payload.length);
  let o = 0;
  out.set(h, o); o += h.length; out.set(nb, o); o += nb.length; out.set(h2, o); o += h2.length;
  out.set(hash, o); o += 32; out.set(payload, o);
  return out;
}
export function isContainer(u8) {
  return u8.length > 38 && u8[0] === 0x4d && u8[1] === 0x4e && u8[2] === 0x5a && (u8[3] === 1 || u8[3] === 2);
}
export function unpackContainer(u8) {
  if (!isContainer(u8)) throw new Error("このアプリで圧縮したファイルではありません");
  if (u8[3] === 2) {
    const method = u8[4] & 15, flags = u8[4] >> 4;
    let [nl, o] = getVarint(u8, 5);
    const name = td.decode(u8.subarray(o, o + nl)); o += nl;
    let size; [size, o] = getVarint(u8, o);
    return { method, flags, name, size, hash: u8.slice(o, o + 32), payload: u8.subarray(o + 32) };
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const method = u8[4], flags = u8[5];
  const nl = dv.getUint16(6, true);
  const name = td.decode(u8.subarray(8, 8 + nl));
  let o = 8 + nl;
  const size = dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 2 ** 32;
  return { method, flags, name, size, hash: u8.slice(o + 8, o + 40), payload: u8.subarray(o + 40) };
}

// ---------- zip precomp ----------
// Finds Deflate streams inside a zip that zlib (pako) reproduces bit-for-bit,
// so they can be stored inflated and re-deflated exactly on restore.
function parseZip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (p === 0xffffffff || n === 0xffff) return null; // zip64: skip
  const entries = [];
  for (let k = 0; k < n; k++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) return null;
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = td.decode(u8.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + el + cl;
    if (lho + 30 > u8.length || dv.getUint32(lho, true) !== 0x04034b50) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    if (method !== 8 || (flags & 1) || csize === 0xffffffff || start + csize > u8.length) continue;
    entries.push({ name, start, csize, usize });
  }
  return entries;
}

function tryReproduce(comp, raw) {
  for (let v = 0; v < ZLIBS.length; v++) for (const level of [6, 9, 5, 8, 7, 4, 3, 2, 1]) {
    let pos = 0, ok = true;
    const d = new ZLIBS[v].Deflate({ level, raw: true, windowBits: 15, memLevel: 8 });
    d.onData = (c) => {
      if (!ok) return;
      if (pos + c.length > comp.length) { ok = false; return; }
      for (let i = 0; i < c.length; i++) if (c[i] !== comp[pos + i]) { ok = false; return; }
      pos += c.length;
    };
    d.onEnd = () => {};
    const STEP = 1 << 16;
    for (let i = 0; i < raw.length && ok; i += STEP) d.push(raw.subarray(i, i + STEP), false);
    if (ok) d.push(new Uint8Array(0), true);
    if (ok && pos === comp.length) return level | (v << 4);
  }
  return 0;
}

export function zipTransform(u8, onProgress = () => {}) {
  const entries = parseZip(u8);
  if (!entries || !entries.length) return null;
  entries.sort((a, b) => a.start - b.start);
  const regions = [];
  let done = 0, total = entries.reduce((s, e) => s + e.csize, 0) || 1, last = -1;
  for (const e of entries) {
    if (e.start < last) continue; // overlapping: skip
    const comp = u8.subarray(e.start, e.start + e.csize);
    let raw;
    try { raw = fflate.inflateSync(comp); } catch { raw = null; }
    if (raw && raw.length === e.usize) {
      const level = tryReproduce(comp, raw);
      if (level) { regions.push({ off: e.start, clen: e.csize, raw, level, name: e.name }); last = e.start + e.csize; }
    }
    done += e.csize; onProgress(done / total);
  }
  if (!regions.length) return { regions: 0, entries: entries.length, data: null };
  const nReg = regions.length;
  const meta = new Uint8Array(4 + 4 + nReg * 13 + 4);
  const dv = new DataView(meta.buffer);
  meta.set([0x5a, 0x50, 0x43, 0x31], 0); // ZPC1
  dv.setUint32(4, nReg, true);
  let o = 8, skelLen = u8.length, rawLen = 0;
  for (const r of regions) {
    dv.setUint32(o, r.off, true); dv.setUint32(o + 4, r.clen, true);
    dv.setUint32(o + 8, r.raw.length, true); meta[o + 12] = r.level; o += 13;
    skelLen -= r.clen; rawLen += r.raw.length;
  }
  dv.setUint32(o, skelLen, true);
  const out = new Uint8Array(meta.length + skelLen + rawLen);
  out.set(meta, 0);
  let w = meta.length, prev = 0;
  for (const r of regions) { out.set(u8.subarray(prev, r.off), w); w += r.off - prev; prev = r.off + r.clen; }
  out.set(u8.subarray(prev), w); w += u8.length - prev;
  for (const r of regions) { out.set(r.raw, w); w += r.raw.length; }
  return { regions: nReg, entries: entries.length, data: out, names: regions.map((r) => r.name) };
}

export function zipRestore(t, onProgress = () => {}) {
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  if (dv.getUint32(0, true) !== 0x3143505a) throw new Error("Zip復元データが壊れています");
  const n = dv.getUint32(4, true);
  const regs = [];
  let o = 8;
  for (let i = 0; i < n; i++) {
    regs.push({ off: dv.getUint32(o, true), clen: dv.getUint32(o + 4, true), rlen: dv.getUint32(o + 8, true), level: t[o + 12] });
    o += 13;
  }
  const skelLen = dv.getUint32(o, true); o += 4;
  const skel = t.subarray(o, o + skelLen);
  let rp = o + skelLen;
  const total = skelLen + regs.reduce((s, r) => s + r.clen, 0);
  const out = new Uint8Array(total);
  let w = 0, sp = 0, prev = 0, i = 0;
  for (const r of regs) {
    const gap = r.off - prev;
    out.set(skel.subarray(sp, sp + gap), w); w += gap; sp += gap;
    const raw = t.subarray(rp, rp + r.rlen); rp += r.rlen;
    const z = ZLIBS[r.level >> 4];
    if (!z) throw new Error("未対応のZip復元データです");
    const c = z.deflateRaw(raw, { level: r.level & 15, windowBits: 15, memLevel: 8 });
    if (c.length !== r.clen) throw new Error("Zipの再構築に失敗しました");
    out.set(c, w); w += c.length; prev = r.off + r.clen;
    onProgress(++i / regs.length);
  }
  out.set(skel.subarray(sp), w);
  return out;
}

// ---------- best-of ----------
// codecs: { [id]: { c(u8)=>u8|Promise, d(u8)=>u8|Promise } }
// Every method is tried on the original bytes and, for a zip whose Deflate
// streams could be unpacked, on the unpacked form too. Candidates are ranked by
// the size of the file that is actually saved (container + .minz.zip wrapper).
export async function compressBest(file, name, codecs, report = () => {}) {
  const hash = await sha256(file);
  const inputs = [{ data: file, flags: 0 }];
  let zipInfo = null;
  if (file.length > 4 && file[0] === 0x50 && file[1] === 0x4b) {
    report({ phase: "zip", progress: 0 });
    const z = zipTransform(file, (p) => report({ phase: "zip", progress: p }));
    if (z) {
      zipInfo = { entries: z.entries, regions: z.regions };
      if (z.data) inputs.push({ data: z.data, flags: 1 });
    }
  }
  const overhead = storedZip(name + ".minz", new Uint8Array(0)).length;
  const finalSize = (flags, method, payload) =>
    packContainer({ method, flags, name, size: file.length, hash, payload: new Uint8Array(0) }).length + payload.length + overhead;
  const cands = [];
  for (const inp of inputs) cands.push({ method: 0, flags: inp.flags, payload: inp.data, ms: 0, size: finalSize(inp.flags, 0, inp.data) });
  const results = [];
  for (const m of [1, 5, 4, 3, 2]) {
    const id = METHODS[m].id;
    if (!codecs[id]) { results.push({ method: m, error: "読み込めませんでした" }); continue; }
    let bestOfMethod = null, err = null;
    for (const inp of inputs) {
      report({ phase: "method", method: m, unpacked: !!inp.flags, of: inputs.length });
      const t0 = Date.now();
      try {
        const payload = await codecs[id].c(inp.data);
        const c = { method: m, flags: inp.flags, payload, ms: Date.now() - t0, size: finalSize(inp.flags, m, payload) };
        cands.push(c);
        if (!bestOfMethod || c.size < bestOfMethod.size) bestOfMethod = c;
      } catch (e) { err = String((e && e.message) || e); }
    }
    results.push(bestOfMethod ? strip(bestOfMethod) : { method: m, error: err });
    report({ phase: "methodDone", result: results[results.length - 1] });
  }
  cands.sort((a, b) => a.size - b.size || a.flags - b.flags);
  // verify the winner (and fall back to the next one if it fails)
  for (const best of cands) {
    report({ phase: "verify", method: best.method });
    const container = packContainer({ method: best.method, flags: best.flags, name, size: file.length, hash, payload: best.payload });
    try {
      const back = await decompressContainer(container, codecs);
      if (back.verified) {
        const unpackedBest = cands.filter((c) => c.flags === 1)[0];
        const plainBest = cands.filter((c) => c.flags === 0)[0];
        return { container, best: strip(best), results, zipInfo, flags: best.flags,
          compare: inputs.length > 1 ? { unpacked: unpackedBest && unpackedBest.size, plain: plainBest && plainBest.size } : null };
      }
    } catch (e) { /* try next */ }
  }
  throw new Error("どの方式でも元に戻ることを確認できませんでした");
}
const strip = (r) => ({ method: r.method, size: r.size, ms: r.ms, flags: r.flags, error: r.error });

export async function decompressContainer(u8, codecs, report = () => {}) {
  const c = unpackContainer(u8);
  const meta = METHODS[c.method];
  if (!meta) throw new Error("未対応の圧縮方式です");
  let data;
  if (c.method === 0) data = c.payload;
  else {
    if (!codecs[meta.id]) throw new Error(meta.label + " を読み込めませんでした");
    data = await codecs[meta.id].d(c.payload);
  }
  if (c.flags & 1) data = zipRestore(data, (p) => report({ phase: "zipRestore", progress: p }));
  const h = await sha256(data);
  return { name: c.name, data, method: c.method, verified: data.length === c.size && eq(h, c.hash), hash: hex(c.hash) };
}

// ---------- download wrapper (stored zip, valid everywhere) ----------
export function storedZip(name, data) {
  return fflate.zipSync({ [name]: [data, { level: 0 }] });
}
export function readUpload(u8) {
  if (isContainer(u8)) return u8;
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    let files;
    try { files = fflate.unzipSync(u8, { filter: (f) => /\.minz$/i.test(f.name) }); } catch { files = null; }
    const k = files && Object.keys(files)[0];
    if (k && isContainer(files[k])) return files[k];
  }
  throw new Error("このアプリで圧縮したファイル（.minz または .minz.zip）を選んでください");
}
