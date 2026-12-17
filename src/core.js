// MINZ core: container format, zip "precomp" transform, best-of compression.
import * as fflate from "fflate";
import * as pako2 from "pako";
import pako1 from "pako1";
import * as TX from "./transform.js";
import { unpack, repack } from "./unpack.js";
// pako1 = classic zlib output (most zip tools), pako2 = Chromium-zlib output
const ZLIBS = [pako1, pako2];

export const METHODS = {
  0: { id: "store", label: "Store" },
  1: { id: "deflate", label: "Deflate level 9" },
  2: { id: "brotli", label: "Brotli quality 11" },
  3: { id: "zstd", label: "Zstandard level 22" },
  4: { id: "xz", label: "XZ (LZMA2) max" },
  5: { id: "ppmd", label: "PPMd max" },
  6: { id: "bzip2", label: "BWT (bzip2) max" },
  7: { id: "jpeg", label: "JPEG recompression (brunsli)" },
  8: { id: "zpaq", label: "ZPAQ context mixing max" },
  9: { id: "blocks", label: "Best method per block" },
};
const MB = 1 << 20;
// ZPAQ is slow (and as slow to restore), so its strongest setting is kept
// for files a phone can handle in reasonable time.
const zpaqMethod = (n) => (n <= 16 * MB ? "5" : n <= 64 * MB ? "4" : null);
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
// v3: same as v2, plus a preprocessing spec (transform.js) right after sha256
// v1 (read only): "MNZ" 0x01 | method | flags | u16 nameLen | name | u64 size | sha256 | payload
function putVarint(arr, n) { while (n >= 128) { arr.push((n % 128) | 128); n = Math.floor(n / 128); } arr.push(n); }
// reading is strict: a damaged or crafted file must not make us read past the end
function getVarint(u8, o) { let n = 0, mul = 1, b, k = 0; do { if (o >= u8.length || k++ > 7) throw new Error("The file is damaged"); b = u8[o++]; n += (b & 127) * mul; mul *= 128; } while (b & 128); return [n, o]; }
// codec errors (some are plain strings) become one clear message
async function dec(codec, p) { try { return await codec.d(p); } catch { throw new Error("The file is damaged"); } }
const MAX_SIZE = 2 ** 32; // 4 GB, far more than a phone can hold anyway
// a restored file's name: no folders, no control characters
export function safeName(n) {
  const base = String(n || "").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return !base || base === "." || base === ".." ? "restored" : base.slice(0, 255);
}
function checkSpec(spec, size) {
  if (![1, 2, 4].includes(spec.s) || spec.c < 1 || spec.c > 64 || spec.off > size) throw new Error("The file is damaged");
}
export function packContainer({ method, flags, name, size, hash, payload, spec }) {
  const nb = te.encode(name).subarray(0, 65535);
  const h = [0x4d, 0x4e, 0x5a, spec ? 0x03 : 0x02, method | (flags << 4)];
  putVarint(h, nb.length);
  const h2 = []; putVarint(h2, size);
  const sp = spec ? TX.encodeSpec(spec) : [];
  const out = new Uint8Array(h.length + nb.length + h2.length + 32 + sp.length + payload.length);
  let o = 0;
  out.set(h, o); o += h.length; out.set(nb, o); o += nb.length; out.set(h2, o); o += h2.length;
  out.set(hash, o); o += 32; out.set(sp, o); o += sp.length; out.set(payload, o);
  return out;
}
export function isContainer(u8) {
  return u8.length > 38 && u8[0] === 0x4d && u8[1] === 0x4e && u8[2] === 0x5a && u8[3] >= 1 && u8[3] <= 3;
}
export function unpackContainer(u8) {
  if (!isContainer(u8)) throw new Error("This file was not made by this app");
  if (u8[3] >= 2) {
    const method = u8[4] & 15, flags = u8[4] >> 4;
    let [nl, o] = getVarint(u8, 5);
    if (nl > 4096 || o + nl > u8.length) throw new Error("The file is damaged");
    const name = td.decode(u8.subarray(o, o + nl)); o += nl;
    let size; [size, o] = getVarint(u8, o);
    if (size > MAX_SIZE || o + 32 > u8.length) throw new Error("The file is damaged");
    const hash = u8.slice(o, o + 32); o += 32;
    let spec = null;
    if (u8[3] === 3) { [spec, o] = TX.decodeSpec(u8, o); checkSpec(spec, size); }
    return { method, flags, name, size, hash, spec, payload: u8.subarray(o) };
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const method = u8[4], flags = u8[5];
  const nl = dv.getUint16(6, true);
  const name = td.decode(u8.subarray(8, 8 + nl));
  let o = 8 + nl;
  if (o + 40 > u8.length) throw new Error("The file is damaged");
  const size = dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 2 ** 32;
  if (size > MAX_SIZE) throw new Error("The file is damaged");
  return { method, flags, name, size, hash: u8.slice(o + 8, o + 40), payload: u8.subarray(o + 40) };
}

// ---------- zip precomp (old files only) ----------
// Version 2 files made before preflate stored Zip entries that pako could
// rebuild bit-for-bit; keep restoring them.
export function zipRestore(t, onProgress = () => {}) {
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  if (dv.getUint32(0, true) !== 0x3143505a) throw new Error("The Zip restore data is damaged");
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
    if (!z) throw new Error("Unsupported Zip restore data");
    const c = z.deflateRaw(raw, { level: r.level & 15, windowBits: 15, memLevel: 8 });
    if (c.length !== r.clen) throw new Error("Could not rebuild the Zip");
    out.set(c, w); w += c.length; prev = r.off + r.clen;
    onProgress(++i / regs.length);
  }
  out.set(skel.subarray(sp), w);
  return out;
}

// ---------- best-of ----------
// codecs: { [id]: { c(u8)=>u8|Promise, d(u8)=>u8|Promise } }
// Every method is tried on the original bytes and, when compressed parts
// (Zip, gzip, PNG, PDF ...) could be unpacked, on the unpacked form too; for
// numeric data, also on the best preprocessed form. Candidates are ranked by
// the size of the file that is actually saved (container + .minz.zip wrapper).
export async function compressBest(file, name, codecs, report = () => {}, mode = "max") {
  // mode "fast": no ZPAQ and no block splitting, one XZ setting. Restoring is fast too.
  const fast = mode === "fast";
  const hash = await sha256(file);
  const inputs = [{ data: file, flags: 0, spec: null, kind: "plain" }];
  let zipInfo = null, txInfo = null;
  if (codecs.preflate) {
    report({ phase: "zip", progress: 0 });
    let z = null;
    try { z = unpack(file, codecs.preflate, (p) => report({ phase: "zip", progress: p }), codecs.jpeg); } catch { z = null; }
    if (z) {
      zipInfo = { zip: z.zip, png: z.png, jpegs: z.jpegs, entries: z.entries, regions: z.regions, packed: z.packed, unpacked: z.unpacked };
      inputs.push({ data: z.data, flags: 2, spec: null, kind: "unzip" });
    }
  }
  if (!zipInfo && codecs.zstd && file.length >= 1024 && !looksLikeText(file)) {
    const t = await findTransform(file, codecs, (p) => report({ phase: "transform", progress: p }));
    if (t) { txInfo = { spec: t.spec, gain: t.gain }; inputs.push({ data: TX.forward(file, t.spec), flags: 0, spec: t.spec, kind: "tx" }); }
  }
  const filter = exeFilter(file);
  const overhead = storedZip(name + ".minz", new Uint8Array(0)).length;
  const finalSize = (inp, method, payload) =>
    packContainer({ method, flags: inp.flags, spec: inp.spec, name, size: file.length, hash, payload: new Uint8Array(0) }).length + payload.length + overhead;
  // When there are several forms of the input, a quick Zstandard pass decides
  // which ones the slow methods are worth running on (all within 3% of the best).
  // The slow methods are skipped for data that a quick pass cannot shrink at
  // all (random or already compressed), where they would only cost time.
  let strong = inputs;
  if (codecs.zstd) {
    report({ phase: "pick" });
    const est = [];
    for (const inp of inputs) est.push((await codecs.zstd.c(inp.data, { level: 9 })).length + (inp.spec ? 4 : 0));
    const lo = Math.min(...est);
    // The unpacked form is always kept: its raw data is much larger than the
    // file, and a quick pass can badly underrate how far the strong methods
    // take it (long repeats beyond the quick pass's reach).
    strong = inputs.filter((inp, i) => (est[i] <= lo * 1.03 || inp.kind === "unzip") && est[i] < inp.data.length * 0.995);
  }
  const SLOW = new Set([5, 4, 8, 6, 2, 3]);
  const cands = [];
  for (const inp of inputs) cands.push({ method: 0, inp, payload: inp.data, ms: 0, size: finalSize(inp, 0, inp.data) });
  const results = [];
  const isJpeg = file.length > 3 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff;
  if (isJpeg && codecs.jpeg) {
    // a JPEG that brunsli can take needs nothing slower
    try { const b = await codecs.jpeg.c(file); if (b.length < file.length * 0.97) strong = []; } catch { /* not a supported JPEG */ }
  }
  const zpaqOk = !fast && strong.length && zpaqMethod(Math.max(...strong.map((i) => i.data.length)));
  report({ phase: "plan", methods: [7, 1, 6, 5, 4, 3, 2, 8].filter((m) => (m !== 7 || isJpeg) && (m !== 8 || zpaqOk) && (!SLOW.has(m) || strong.length)) });
  for (const m of [7, 1, 6, 5, 4, 3, 2, 8]) {
    const id = METHODS[m].id;
    if (m === 7 && !isJpeg) continue; // JPEG only
    if (m === 8 && !zpaqOk) continue;
    if (SLOW.has(m) && !strong.length) continue;
    if (!codecs[id]) { results.push({ method: m, error: "Could not load" }); continue; }
    let bestOfMethod = null, err = null;
    for (const inp of m === 7 ? inputs.slice(0, 1) : SLOW.has(m) ? strong : inputs) {
      report({ phase: "method", method: m, kind: inp.kind, of: (m === 7 ? 1 : SLOW.has(m) ? strong.length : inputs.length) });
      const t0 = Date.now();
      try {
        // flash: lighter Brotli and Zstandard settings for inputs over 2 MB
        const big = fast && inp.data.length > 2 * MB;
        const opts = m === 4 ? { filter: inp.kind === "plain" ? filter : null, fast } : m === 8 ? { method: zpaqMethod(inp.data.length) }
          : m === 2 ? { quality: big ? 9 : 11 } : m === 3 && big ? { level: 19 } : {};
        const payload = await codecs[id].c(inp.data, opts);
        const c = { method: m, inp, payload, ms: Date.now() - t0, size: finalSize(inp, m, payload) };
        if (!bestOfMethod || c.size < bestOfMethod.size) bestOfMethod = c; // only one result per method is kept (memory)
      } catch (e) { err = String((e && e.message) || e); }
    }
    if (bestOfMethod) cands.push(bestOfMethod);
    results.push(bestOfMethod ? strip(bestOfMethod) : { method: m, error: err });
    report({ phase: "methodDone", result: results[results.length - 1] });
  }
  cands.sort((a, b) => a.size - b.size || inputs.indexOf(a.inp) - inputs.indexOf(b.inp));
  // block splitting: parts of different kinds (text, numbers, already
  // compressed) each get their own best method
  const top = cands[0];
  if (top && top.method !== 0 && !fast) {
    const segs = segment(top.inp.data);
    if (segs.length > 1) {
      report({ phase: "blocks", count: segs.length });
      const t0 = Date.now();
      try {
        const payload = await compressBlocks(top.inp.data, segs, codecs, (p) => report({ phase: "blocks", count: segs.length, progress: p }));
        const c = { method: 9, inp: top.inp, payload, ms: Date.now() - t0, size: finalSize(top.inp, 9, payload), blocks: segs.length };
        cands.push(c);
        results.push(strip(c));
        report({ phase: "methodDone", result: strip(c) });
        cands.sort((a, b) => a.size - b.size || inputs.indexOf(a.inp) - inputs.indexOf(b.inp));
      } catch (e) { results.push({ method: 9, error: String((e && e.message) || e) }); }
    }
  }
  const bestOf = (kind) => { const c = cands.find((x) => x.inp.kind === kind); return c ? c.size : null; };
  // verify the winner (and fall back to the next one if it fails)
  for (const best of cands) {
    report({ phase: "verify", method: best.method });
    const container = packContainer({ method: best.method, flags: best.inp.flags, spec: best.inp.spec, name, size: file.length, hash, payload: best.payload });
    try {
      const back = await decompressContainer(container, codecs);
      if (back.verified) {
        return { container, best: strip(best), results, zipInfo, txInfo, filter, flags: best.inp.flags,
          compare: inputs.length > 1 ? { plain: bestOf("plain"), unpacked: bestOf("unzip"), tx: bestOf("tx") } : null };
      }
    } catch (e) { /* try next */ }
  }
  throw new Error("No method could be verified to restore the file");
}

// ---------- block splitting ----------
const CHUNK = 64 * 1024, MIN_SEG = 256 * 1024;
function classify(u8) {
  if (looksLikeText(u8)) return 1;
  const f = new Uint32Array(256); for (let i = 0; i < u8.length; i++) f[u8[i]]++;
  let h = 0; for (const c of f) if (c) { const p = c / u8.length; h -= p * Math.log2(p); }
  return h > 7.9 ? 3 : 2; // 3: looks already compressed
}
export function segment(u8) {
  if (u8.length < 2 * MIN_SEG) return [{ start: 0, end: u8.length }];
  const segs = [];
  for (let o = 0; o < u8.length; o += CHUNK) {
    const e = Math.min(u8.length, o + CHUNK), k = classify(u8.subarray(o, e));
    const last = segs[segs.length - 1];
    if (last && last.k === k) last.end = e; else segs.push({ start: o, end: e, k });
  }
  // fold short runs into the previous part
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && (s.end - s.start < MIN_SEG || last.end - last.start < MIN_SEG)) { last.end = s.end; if (s.end - s.start > MIN_SEG) last.k = s.k; }
    else out.push({ ...s });
  }
  return out;
}
async function compressBlocks(data, segs, codecs, onProgress) {
  const parts = [];
  let i = 0;
  for (const sg of segs) {
    const u = data.subarray(sg.start, sg.end);
    let best = { method: 0, spec: null, payload: u };
    const tryAll = async (x, spec) => {
      for (const m of codecs.zpaq && zpaqMethod(x.length) ? [8, 4] : [4, 5, 2]) {
        const id = METHODS[m].id;
        if (!codecs[id] || (m === 8 && !zpaqMethod(x.length))) continue;
        try {
          const p = await codecs[id].c(x, m === 8 ? { method: zpaqMethod(x.length) } : {});
          if (p.length + (spec ? 4 : 0) < best.payload.length + (best.spec ? 4 : 0)) best = { method: m, spec, payload: p };
        } catch { /* skip */ }
      }
    };
    if (classify(u.subarray(0, Math.min(u.length, CHUNK))) !== 3) {
      await tryAll(u, null);
      if (!looksLikeText(u) && codecs.zstd) {
        const t = await findTransform(u, codecs, () => {}, false);
        if (t) await tryAll(TX.forward(u, t.spec), t.spec);
      }
    }
    parts.push(best);
    onProgress(++i / segs.length);
  }
  const h = [0x42, 0x4c, 0x4b, 0x31]; putVarint(h, parts.length);
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    h.push(p.method | (p.spec ? 16 : 0));
    if (p.spec) h.push(...TX.encodeSpec(p.spec));
    putVarint(h, segs[k].end - segs[k].start); putVarint(h, p.payload.length);
  }
  const out = new Uint8Array(h.length + parts.reduce((s, p) => s + p.payload.length, 0));
  out.set(h, 0); let w = h.length;
  for (const p of parts) { out.set(p.payload, w); w += p.payload.length; }
  return out;
}
async function decompressBlocks(u8, codecs) {
  if (u8[0] !== 0x42 || u8[1] !== 0x4c || u8[2] !== 0x4b || u8[3] !== 0x31) throw new Error("The block data is damaged");
  let [n, o] = getVarint(u8, 4);
  if (n > 1e6) throw new Error("The block data is damaged");
  const hd = [];
  for (let k = 0; k < n; k++) {
    const b = u8[o++]; let spec = null;
    if (b & 16) [spec, o] = TX.decodeSpec(u8, o);
    let rl, cl; [rl, o] = getVarint(u8, o); [cl, o] = getVarint(u8, o);
    if (spec) checkSpec(spec, rl);
    if ((b & 15) > 8 || (b & 15) === 7) throw new Error("The block data is damaged");
    hd.push({ method: b & 15, spec, rl, cl });
  }
  const total = hd.reduce((s, x) => s + x.rl, 0);
  if (total > MAX_SIZE || o + hd.reduce((s, x) => s + x.cl, 0) > u8.length) throw new Error("The block data is damaged");
  const out = new Uint8Array(total);
  let w = 0;
  for (const x of hd) {
    const p = u8.subarray(o, o + x.cl); o += x.cl;
    const codec = x.method === 0 ? null : codecs[METHODS[x.method].id];
    if (x.method !== 0 && !codec) throw new Error("Could not load " + METHODS[x.method].label);
    let d = x.method === 0 ? p : await dec(codec, p);
    if (x.spec) d = TX.inverse(d, x.spec);
    if (d.length !== x.rl) throw new Error("A block has the wrong length");
    out.set(d, w); w += d.length;
  }
  return out;
}

// mostly printable text? (preprocessing for numbers rarely helps text)
function looksLikeText(u8) {
  const n = Math.min(u8.length, 65536); let bad = 0;
  for (let i = 0; i < n; i++) { const b = u8[i]; if (b < 9 || (b > 13 && b < 32) || b === 127) bad++; }
  return bad < n * 0.01;
}

// Try every preprocessing setting on a sample with fast Zstandard and keep the
// best one if it shrinks the sample by at least 3%.
async function findTransform(file, codecs, onProgress, header = true) {
  const off = header ? TX.guessOffset(file) : 0;
  const SAMPLE = 512 * 1024;
  const start = off && off < file.length ? off : 0;
  const sample = file.subarray(start, Math.min(file.length, start + SAMPLE));
  const est = async (x) => (await codecs.zstd.c(x, { level: 3 })).length;
  const base = await est(sample);
  const list = TX.candidates(0);
  let best = null;
  for (let i = 0; i < list.length; i++) {
    const sz = await est(TX.forward(sample, list[i]));
    if (!best || sz < best.sz) best = { sz, spec: list[i] };
    onProgress((i + 1) / list.length);
  }
  if (!best || best.sz > base * 0.97) return null;
  return { spec: { ...best.spec, off: start }, gain: 1 - best.sz / base };
}

// executables: pick 7-Zip's branch-call filter for the CPU (helps XZ)
function exeFilter(u8) {
  if (u8.length < 64) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let m = null;
  if (dv.getUint32(0) === 0x7f454c46) { // ELF
    const em = u8[5] === 2 ? dv.getUint16(18) : dv.getUint16(18, true);
    m = { 3: "x86", 62: "x86", 183: "arm64", 40: "arm", 243: "riscv" }[em];
  } else if (u8[0] === 0x4d && u8[1] === 0x5a) { // PE
    const pe = dv.getUint32(60, true);
    if (pe + 6 < u8.length && dv.getUint32(pe) === 0x50450000) {
      const mc = dv.getUint16(pe + 4, true);
      m = { 0x14c: "x86", 0x8664: "x86", 0xaa64: "arm64", 0x1c0: "arm", 0x1c4: "armt" }[mc];
    }
  } else {
    const mg = dv.getUint32(0, true);
    if (mg === 0xfeedfacf || mg === 0xfeedface) {
      const ct = dv.getUint32(4, true);
      m = { 7: "x86", 0x01000007: "x86", 0x0100000c: "arm64", 12: "arm" }[ct];
    }
  }
  return { x86: "BCJ", arm64: "ARM64", arm: "ARM", armt: "ARMT", riscv: "RISCV" }[m] || null;
}
const strip = (r) => ({ method: r.method, size: r.size, ms: r.ms, blocks: r.blocks, flags: r.inp ? r.inp.flags : r.flags, kind: r.inp ? r.inp.kind : undefined, error: r.error });

export async function decompressContainer(u8, codecs, report = () => {}) {
  const c = unpackContainer(u8);
  const meta = METHODS[c.method];
  if (!meta) throw new Error("Unsupported compression method");
  let data;
  if (c.method === 0) data = c.payload;
  else if (c.method === 9) data = await decompressBlocks(c.payload, codecs);
  else {
    if (!codecs[meta.id]) throw new Error("Could not load " + meta.label);
    data = await dec(codecs[meta.id], c.payload);
  }
  if (c.spec) data = TX.inverse(data, c.spec);
  if (c.flags & 2) {
    if (!codecs.preflate) throw new Error("Could not load preflate");
    data = repack(data, codecs.preflate, (p) => report({ phase: "zipRestore", progress: p }), codecs.jpeg, c.flags & 1 ? 0 : c.size);
  }
  if (c.flags & 1) data = zipRestore(data, (p) => report({ phase: "zipRestore", progress: p }));
  const h = await sha256(data);
  return { name: safeName(c.name), data, method: c.method, verified: data.length === c.size && eq(h, c.hash), hash: hex(c.hash) };
}

// ---------- download wrapper (stored zip, valid everywhere) ----------
export function storedZip(name, data) {
  return fflate.zipSync({ [name]: [data, { level: 0 }] });
}
// several files in one uncompressed Zip, similar kinds next to each other
export function bundle(files) {
  const ext = (n) => (n.includes(".") ? n.split(".").pop().toLowerCase() : "");
  const sorted = files.slice().sort((a, b) => ext(a.name).localeCompare(ext(b.name)) || a.name.localeCompare(b.name));
  const obj = {}, used = new Set();
  for (const f of sorted) {
    let n = f.name, k = 2;
    while (used.has(n)) { const d = f.name.lastIndexOf("."); n = d > 0 ? f.name.slice(0, d) + "-" + k + f.name.slice(d) : f.name + "-" + k; k++; }
    used.add(n); obj[n] = [f.data, { level: 0 }];
  }
  return fflate.zipSync(obj);
}
export function readUpload(u8) {
  if (isContainer(u8)) return u8;
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    let files;
    // only the first .minz inside, and only if its stated size is sane
    let taken = false;
    const pick = (f) => { if (taken || !/\.minz$/i.test(f.name) || f.originalSize > MAX_SIZE || (f.compression !== 0 && f.compression !== 8)) return false; return (taken = true); };
    try { files = fflate.unzipSync(u8, { filter: pick }); } catch { files = null; }
    const k = files && Object.keys(files)[0];
    if (k && isContainer(files[k])) return files[k];
  }
  throw new Error("Choose a file made by this app (.minz or .minz.zip)");
}
