import * as fflate from "fflate";
import SevenZip from "7z-wasm/7zz.es6.js";
import { initialize as zstdInit } from "../node_modules/@bokuweb/zstd-wasm/dist/web/module.js";
import { compress as zc } from "../node_modules/@bokuweb/zstd-wasm/dist/web/simple/compress.js";
import { decompress as zd } from "../node_modules/@bokuweb/zstd-wasm/dist/web/simple/decompress.js";
import brotliInit, * as brotli from "../node_modules/brotli-wasm/pkg.web/brotli_wasm.js";
import { make7z } from "./sevenzip.js";
import { makePreflate } from "./preflate.js";
import { makeBrunsli } from "./brunsli.js";
import { makeZpaq } from "./zpaq.js";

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
      codecs.brotli = { c: (u, o = {}) => brotli.compress(u, { quality: o.quality || 11 }), d: (u) => brotli.decompress(u) };
    })().catch((e) => (errors.brotli = String(e))),
    (async () => {
      const bytes = await fetchBytes("zstd.wasm");
      await zstdInit(async () => bytes);
      codecs.zstd = { c: (u, o = {}) => zc(u, o.level || (u.length <= 16 * MB ? 22 : 19)), d: (u) => zd(u) };
    })().catch((e) => (errors.zstd = String(e))),
    (async () => {
      const mod = await WebAssembly.compile(await fetchBytes("7zz.wasm"));
      const factory = () => SevenZip({
        print() {}, printErr() {},
        locateFile: (p) => p,
        instantiateWasm(imports, cb) { WebAssembly.instantiate(mod, imports).then((inst) => cb(inst, mod)); return {}; },
      });
      const s = make7z(factory);
      codecs.xz = s.xz; codecs.ppmd = s.ppmd; codecs.bzip2 = s.bzip2;
    })().catch((e) => (errors.xz = errors.ppmd = errors.bzip2 = String(e))),
    (async () => {
      codecs.preflate = makePreflate(await WebAssembly.compile(await fetchBytes("preflate.wasm")));
    })().catch((e) => (errors.preflate = String(e))),
    (async () => {
      codecs.jpeg = makeBrunsli(await WebAssembly.compile(await fetchBytes("brunsli.wasm")));
    })().catch((e) => (errors.jpeg = String(e))),
    (async () => {
      codecs.zpaq = makeZpaq(await WebAssembly.compile(await fetchBytes("zpaq.wasm")));
    })().catch((e) => (errors.zpaq = String(e))),
  ]);
  onStatus(errors);
  return { codecs, errors };
}
