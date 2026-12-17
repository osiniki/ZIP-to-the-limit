import * as fflate from "fflate";
import SevenZip from "7z-wasm/7zz.es6.js";
import { initialize as zstdInit } from "../node_modules/@bokuweb/zstd-wasm/dist/web/module.js";
import { compress as zc } from "../node_modules/@bokuweb/zstd-wasm/dist/web/simple/compress.js";
import { decompress as zd } from "../node_modules/@bokuweb/zstd-wasm/dist/web/simple/decompress.js";
import brotliInit, * as brotli from "../node_modules/brotli-wasm/pkg.web/brotli_wasm.js";
import { make7z } from "./sevenzip.js";

const MB = 1 << 20;
// Loads every codec it can. fetchBytes(name) -> Promise<Uint8Array>
export async function loadCodecs(fetchBytes, onStatus = () => {}) {
  const codecs = {
    deflate: { c: (u) => fflate.deflateSync(u, { level: 9, mem: 12 }), d: (u) => fflate.inflateSync(u) },
  };
  const errors = {};
  await Promise.all([
    (async () => {
      const mod = await WebAssembly.compile(await fetchBytes("brotli.wasm"));
      await brotliInit(mod);
      codecs.brotli = { c: (u) => brotli.compress(u, { quality: 11 }), d: (u) => brotli.decompress(u) };
    })().catch((e) => (errors.brotli = String(e))),
    (async () => {
      const bytes = await fetchBytes("zstd.wasm");
      await zstdInit(async () => bytes);
      codecs.zstd = { c: (u) => zc(u, u.length <= 16 * MB ? 22 : 19), d: (u) => zd(u) };
    })().catch((e) => (errors.zstd = String(e))),
    (async () => {
      const mod = await WebAssembly.compile(await fetchBytes("7zz.wasm"));
      const factory = () => SevenZip({
        print() {}, printErr() {},
        locateFile: (p) => p,
        instantiateWasm(imports, cb) { WebAssembly.instantiate(mod, imports).then((inst) => cb(inst, mod)); return {}; },
      });
      const s = make7z(factory);
      codecs.xz = s.xz; codecs.ppmd = s.ppmd;
    })().catch((e) => (errors.xz = errors.ppmd = String(e))),
  ]);
  onStatus(errors);
  return { codecs, errors };
}
