// Reversible numeric preprocessing: optional per-channel delta on little-endian
// words, then optional byte-plane transposition. Helps audio, images, tables
// and sensor data, where neighbouring values are similar.
// spec = { off, s (word bytes 1|2|4), c (channels/words per record), d (0|1), t (0|1) }
const ARR = { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array };

export function forward(u8, spec) {
  const { off, s, c, d, t } = spec;
  const rec = s * c, n = Math.floor((u8.length - off) / rec) * rec;
  const out = new Uint8Array(u8.length);
  out.set(u8.subarray(0, off)); out.set(u8.subarray(off + n), off + n);
  const body = u8.slice(off, off + n); // aligned copy
  if (d) {
    const A = new ARR[s](body.buffer), src = A.slice();
    for (let i = c; i < A.length; i++) A[i] = src[i] - src[i - c];
  }
  if (t) {
    const rows = n / rec;
    for (let b = 0; b < rec; b++) { const base = off + b * rows; for (let r = 0; r < rows; r++) out[base + r] = body[r * rec + b]; }
  } else out.set(body, off);
  return out;
}

export function inverse(u8, spec) {
  const { off, s, c, d, t } = spec;
  const rec = s * c, n = Math.floor((u8.length - off) / rec) * rec;
  const out = new Uint8Array(u8.length);
  out.set(u8.subarray(0, off)); out.set(u8.subarray(off + n), off + n);
  let body;
  if (t) {
    body = new Uint8Array(n); const rows = n / rec;
    for (let b = 0; b < rec; b++) { const base = off + b * rows; for (let r = 0; r < rows; r++) body[r * rec + b] = u8[base + r]; }
  } else body = u8.slice(off, off + n);
  if (d) {
    const A = new ARR[s](body.buffer);
    for (let i = c; i < A.length; i++) A[i] = A[i] + A[i - c];
  }
  out.set(body, off);
  return out;
}

export function encodeSpec(spec) { return [spec.s | (spec.d << 4) | (spec.t << 5), spec.c, ...varint(spec.off)]; }
export function decodeSpec(u8, o) {
  const b = u8[o], c = u8[o + 1]; let off; [off, o] = getVarint(u8, o + 2);
  return [{ s: b & 15, d: (b >> 4) & 1, t: (b >> 5) & 1, c, off }, o];
}
function varint(n) { const a = []; while (n >= 128) { a.push((n % 128) | 128); n = Math.floor(n / 128); } a.push(n); return a; }
function getVarint(u8, o) { let n = 0, mul = 1, b, k = 0; do { if (o >= u8.length || k++ > 7) throw new Error("The file is damaged"); b = u8[o++]; n += (b & 127) * mul; mul *= 128; } while (b & 128); return [n, o]; }

// header size of a few uncompressed formats, so records line up
export function guessOffset(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length > 54 && u8[0] === 0x42 && u8[1] === 0x4d) { const o = dv.getUint32(10, true); if (o < u8.length) return o; } // BMP
  if (u8.length > 44 && dv.getUint32(0) === 0x52494646 && dv.getUint32(8) === 0x57415645) { // RIFF WAVE
    let p = 12;
    while (p + 8 <= u8.length) { const id = dv.getUint32(p), sz = dv.getUint32(p + 4, true); if (id === 0x64617461) return p + 8; p += 8 + sz + (sz & 1); }
  }
  return 0;
}

export function candidates(off) {
  const list = [];
  const offs = off ? [off, 0] : [0];
  for (const o of offs) for (const s of [1, 2, 4]) for (const c of [1, 2, 3, 4, 6, 8, 12, 16]) {
    if (s * c > 32) continue;
    for (const d of [0, 1]) for (const t of [0, 1]) {
      if (!d && !t) continue;
      if (t && s * c === 1) continue;
      if (!t && s === 1 && c > 4 && c !== 12) continue;
      list.push({ off: o, s, c, d, t });
    }
  }
  return list;
}
