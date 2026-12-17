import fs from "fs";
import { loadCodecs } from "../src/codecs-web.js";
import { compressBest, decompressContainer, METHODS, storedZip, readUpload } from "../src/core.js";
const map = { "brotli.wasm": "node_modules/brotli-wasm/pkg.web/brotli_wasm_bg.wasm", "zstd.wasm": "node_modules/@bokuweb/zstd-wasm/dist/web/zstd.wasm", "7zz.wasm": "node_modules/7z-wasm/7zz.wasm" };
const { codecs, errors } = await loadCodecs(async (n) => new Uint8Array(fs.readFileSync(map[n])));
console.log("errors", errors);
for (const f of process.argv.slice(2)) {
  const data = new Uint8Array(fs.readFileSync(f));
  const t = Date.now();
  const r = await compressBest(data, f.split("/").pop(), codecs);
  const line = r.results.map(x => `${METHODS[x.method].id}=${x.error ? "ERR:" + x.error : x.size + "(" + x.ms + "ms)"}`).join(" ");
  const back = await decompressContainer(readUpload(storedZip("x.minz", r.container)), codecs);
  const same = back.data.length === data.length && Buffer.compare(Buffer.from(back.data), Buffer.from(data)) === 0;
  console.log(`${f}: ${data.length} -> ${r.container.length} [${METHODS[r.best.method].id}] zip=${JSON.stringify(r.zipInfo)} roundtrip=${back.verified}/${same} ${Date.now()-t}ms\n   ${line}`);
}
