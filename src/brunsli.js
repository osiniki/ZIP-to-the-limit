// brunsli (Google, MIT) compiled to WebAssembly: stores a JPEG about 20%
// smaller with no change to the picture, and rebuilds the exact same file.
import { instantiate, put, get } from "./wasi.js";
export function makeBrunsli(module) {
  const run = (fn, u8) => {
    const x = instantiate(module);
    const p = put(x, "bs_alloc", u8);
    if (!x[fn](p, u8.length)) throw new Error(fn === "bs_encode" ? "This JPEG is not supported" : "Could not restore the JPEG");
    return get(x, x.bs_out_ptr(), x.bs_out_len());
  };
  return { c: (u8) => run("bs_encode", u8), d: (u8) => run("bs_decode", u8) };
}
