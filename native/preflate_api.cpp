// Small C interface for the WebAssembly build (full-power)
#include <stdint.h>
#include <stdlib.h>
#include <vector>
#include "preflate_decoder.h"
#include "preflate_reencoder.h"
#include "support/memstream.h"

static std::vector<unsigned char> g_out, g_diff;

extern "C" {
__attribute__((export_name("pf_alloc"))) void* pf_alloc(size_t n) { return malloc(n ? n : 1); }
__attribute__((export_name("pf_free"))) void pf_free(void* p) { free(p); }
__attribute__((export_name("pf_out_ptr"))) const unsigned char* pf_out_ptr() { return g_out.data(); }
__attribute__((export_name("pf_out_len"))) size_t pf_out_len() { return g_out.size(); }
__attribute__((export_name("pf_diff_ptr"))) const unsigned char* pf_diff_ptr() { return g_diff.data(); }
__attribute__((export_name("pf_diff_len"))) size_t pf_diff_len() { return g_diff.size(); }
__attribute__((export_name("pf_clear"))) void pf_clear() { std::vector<unsigned char>().swap(g_out); std::vector<unsigned char>().swap(g_diff); }

// Decode one raw deflate stream at the start of `in`. Returns the number of
// compressed bytes it used (0 = failed). Unpacked data and the diff needed to
// rebuild the exact stream are kept until the next call.
__attribute__((export_name("pf_decode"))) size_t pf_decode(const unsigned char* in, size_t len, size_t metaBlock) {
  pf_clear();
  std::vector<uint8_t> content(in, in + len);
  MemStream mem(content);
  uint64_t used = 0;
  bool ok = preflate_decode(g_out, g_diff, used, mem, [] {}, 0, metaBlock ? metaBlock : (1u << 21));
  if (!ok) { pf_clear(); return 0; }
  return (size_t)used;
}

__attribute__((export_name("pf_reencode"))) int pf_reencode(const unsigned char* diff, size_t dlen, const unsigned char* raw, size_t rlen) {
  pf_clear();
  std::vector<unsigned char> d(diff, diff + dlen), r(raw, raw + rlen);
  return preflate_reencode(g_out, d, r) ? 1 : 0;
}
}
