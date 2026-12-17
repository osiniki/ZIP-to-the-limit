// libzpaq (Matt Mahoney, public domain) compiled to WebAssembly: context
// mixing, which predicts each bit from many models at once. Slow but strong.
import { instantiate, put, get } from "./wasi.js";
export function makeZpaq(module) {
  return {
    c(u8, opts = {}) {
      const x = instantiate(module);
      const p = put(x, "zp_alloc", u8);
      const m = new TextEncoder().encode((opts.method || "5") + "\0");
      x.zp_compress(p, u8.length, put(x, "zp_alloc", m));
      return get(x, x.zp_out_ptr(), x.zp_out_len());
    },
    d(u8) {
      const x = instantiate(module);
      const p = put(x, "zp_alloc", u8);
      x.zp_decompress(p, u8.length);
      return get(x, x.zp_out_ptr(), x.zp_out_len());
    },
  };
}
