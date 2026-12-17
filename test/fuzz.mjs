import fs from "fs";
import { loadCodecs } from "../src/codecs-web.js";
import { compressBest, decompressContainer, safeName } from "../src/core.js";
const map = (n) => "app/" + n;
const { codecs } = await loadCodecs(async (n) => new Uint8Array(fs.readFileSync(map(n))));
console.log(["../../etc/passwd","a\\b\\c.txt","..","x\u0001y.txt",""].map(safeName));
// Usage: npm run test:fuzz -- file ...  (breaks each result 60 ways; nothing may pass as verified)
const files = process.argv.slice(2);
let crashes=0, wrong=0, total=0;
for (const f of files) {
  const d = new Uint8Array(fs.readFileSync(f));
  const r = await compressBest(d, "../" + f.split("/").pop(), codecs, ()=>{}, "fast");
  const back = await decompressContainer(r.container, codecs); console.log(f, "name:", back.name, back.verified);
  // flip / truncate random bytes and make sure nothing passes as verified and nothing hangs
  for (let i = 0; i < 60; i++) {
    const c = r.container.slice(); total++;
    if (i % 3 === 0) { const k = 5 + Math.floor(Math.random() * Math.min(80, c.length - 6)); c[k] = Math.floor(Math.random()*256); }
    else if (i % 3 === 1) { const k = Math.floor(Math.random() * c.length); c[k] ^= 1 << (i % 8); }
    let x = c; if (i % 7 === 0) x = c.subarray(0, Math.floor(c.length * Math.random()));
    try { const b = await decompressContainer(x, codecs); if (b.verified && Buffer.compare(Buffer.from(b.data), Buffer.from(d)) !== 0) wrong++; }
    catch (e) { if (!(e instanceof Error)) { crashes++; if (crashes < 4) console.log("thrown:", typeof e, String(e).slice(0,100)); } }
  }
}
console.log("mutations", total, "wrong-but-verified", wrong, "non-Error throws", crashes);
process.exit(wrong || crashes ? 1 : 0);
