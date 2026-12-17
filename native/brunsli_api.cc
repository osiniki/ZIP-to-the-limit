// Small C interface for the WebAssembly build of brunsli (full-power)
#include <stdlib.h>
#include <vector>
#include <brunsli/encode.h>
#include <brunsli/decode.h>
static std::vector<unsigned char> g_out;
static size_t sink(void* d, const unsigned char* b, size_t n) { g_out.insert(g_out.end(), b, b + n); return n; }
extern "C" {
__attribute__((export_name("bs_alloc"))) void* bs_alloc(size_t n) { return malloc(n ? n : 1); }
__attribute__((export_name("bs_out_ptr"))) const unsigned char* bs_out_ptr() { return g_out.data(); }
__attribute__((export_name("bs_out_len"))) size_t bs_out_len() { return g_out.size(); }
__attribute__((export_name("bs_encode"))) int bs_encode(const unsigned char* in, size_t len) { g_out.clear(); return EncodeBrunsli(len, in, nullptr, sink); }
__attribute__((export_name("bs_decode"))) int bs_decode(const unsigned char* in, size_t len) { g_out.clear(); return DecodeBrunsli(len, in, nullptr, sink); }
}
