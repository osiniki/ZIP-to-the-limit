import fs from "fs";
import { loadCodecs } from "../src/codecs-web.js";
import { compressBest, decompressContainer, METHODS, storedZip, readUpload } from "../src/core.js";
// 圧縮して元に戻し、1バイトも違わないか確かめます。使い方: npm test -- ファイル ...
const map = { "brotli.wasm": "app/brotli.wasm", "zstd.wasm": "app/zstd.wasm", "7zz.wasm": "app/7zz.wasm", "preflate.wasm": "app/preflate.wasm", "brunsli.wasm": "app/brunsli.wasm", "zpaq.wasm": "app/zpaq.wasm" };
const { codecs, errors } = await loadCodecs(async (n) => new Uint8Array(fs.readFileSync(map[n])));
if (errors && errors.length) console.log("読み込めなかった方式:", errors);
let bad = 0;
for (const f of process.argv.slice(2)) {
  const data = new Uint8Array(fs.readFileSync(f)); const name = f.split("/").pop();
  const t0 = Date.now();
  const r = await compressBest(data, name, codecs, () => {}, process.env.MODE || "max");
  const saved = storedZip(name + ".minz", r.container);
  const t1 = Date.now();
  const back = await decompressContainer(readUpload(saved), codecs);
  const same = back.data.length === data.length && Buffer.compare(Buffer.from(back.data), Buffer.from(data)) === 0;
  if (!(back.verified && same)) bad++;
  console.log(`${name}: ${data.length} -> ${saved.length} B [${METHODS[r.best.method].id}${r.best.kind ? "+" + r.best.kind : ""}] 圧縮 ${t1 - t0}ms 復元 ${Date.now() - t1}ms 一致=${back.verified && same}`);
  console.log("   " + r.results.map(x => `${METHODS[x.method].id}=${x.error ? "ERR " + x.error : x.size}`).join(" "));
}
process.exit(bad ? 1 : 0);
