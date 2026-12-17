// Regression tests: each case must restore exactly and stay under its size limit.
import fs from "fs";
import * as fflate from "fflate";
import { loadCodecs } from "../src/codecs-web.js";
import { compressBest, decompressContainer, storedZip, readUpload } from "../src/core.js";
const dir = process.env.WASM_DIR || "app";
const names = ["brotli.wasm", "zstd.wasm", "7zz.wasm", "preflate.wasm", "brunsli.wasm", "zpaq.wasm"];
const { codecs } = await loadCodecs(async (n) => new Uint8Array(fs.readFileSync(dir + "/" + n)));
// a log with long repeats, gzipped: the quick estimate once dropped the unpacked
// form and left the file almost unchanged (review, 2026-12-18)
let seed = 1; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const words = ["alpha", "beta", "gamma", "delta", "error", "warning", "info", "request", "user", "id"];
let text = ""; for (let i = 0; i < 60000; i++) text += `2026-12-18 INFO request id=${i % 50} user=${words[Math.floor(rnd() * 10)]} status=ok\n`;
const gz = fflate.gzipSync(new TextEncoder().encode(text), { level: 9 });
const cases = [{ name: "repeats.log.gz", data: gz, mode: "fast", max: 0.6 }];
let bad = 0;
for (const c of cases) {
  const r = await compressBest(c.data, c.name, codecs, () => {}, c.mode);
  const saved = storedZip(c.name + ".minz", r.container);
  const back = await decompressContainer(readUpload(saved), codecs);
  const same = Buffer.compare(Buffer.from(back.data), Buffer.from(c.data)) === 0 && back.verified;
  const ok = same && saved.length <= c.data.length * c.max;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${c.name} (${c.mode}): ${c.data.length} -> ${saved.length} B, limit ${Math.floor(c.data.length * c.max)}, restored=${same}`);
}
process.exit(bad ? 1 : 0);
