// preflate (Dirk Steinke, Apache-2.0) compiled to WebAssembly: unpacks any
// Deflate stream and keeps a small "diff" that rebuilds the exact original
// stream, whichever program made it.
import { instantiate, put, get } from "./wasi.js";
export function makePreflate(module) {
  return {
    // returns { raw, diff, used } or null
    decode(comp) {
      const x = instantiate(module);
      const p = put(x, "pf_alloc", comp);
      const used = x.pf_decode(p, comp.length, 0);
      if (!used) return null;
      return { used, raw: get(x, x.pf_out_ptr(), x.pf_out_len()), diff: get(x, x.pf_diff_ptr(), x.pf_diff_len()) };
    },
    reencode(diff, raw) {
      const x = instantiate(module);
      const pd = put(x, "pf_alloc", diff), pr = put(x, "pf_alloc", raw);
      if (!x.pf_reencode(pd, diff.length, pr, raw.length)) return null;
      return get(x, x.pf_out_ptr(), x.pf_out_len());
    },
  };
}
