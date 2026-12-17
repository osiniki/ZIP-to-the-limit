// Small C interface for the WebAssembly build of libzpaq (public domain), full-power
#include <stdlib.h>
#include <string.h>
#include <vector>
#include "libzpaq.h"
static std::vector<unsigned char> g_out;
void libzpaq::error(const char* msg) { abort(); }
struct MemIn : libzpaq::Reader { const unsigned char* p; size_t n, i = 0; int get() { return i < n ? p[i++] : -1; }
  int read(char* buf, int k) { size_t m = n - i < (size_t)k ? n - i : (size_t)k; memcpy(buf, p + i, m); i += m; return (int)m; } };
struct MemOut : libzpaq::Writer { void put(int c) { g_out.push_back((unsigned char)c); }
  void write(const char* buf, int k) { g_out.insert(g_out.end(), buf, buf + k); } };
extern "C" {
__attribute__((export_name("zp_alloc"))) void* zp_alloc(size_t n) { return malloc(n ? n : 1); }
__attribute__((export_name("zp_out_ptr"))) const unsigned char* zp_out_ptr() { return g_out.data(); }
__attribute__((export_name("zp_out_len"))) size_t zp_out_len() { return g_out.size(); }
__attribute__((export_name("zp_compress"))) int zp_compress(const unsigned char* in, size_t len, const char* method) {
  g_out.clear(); MemIn r; r.p = in; r.n = len; MemOut w; libzpaq::compress(&r, &w, method); return 1; }
__attribute__((export_name("zp_decompress"))) int zp_decompress(const unsigned char* in, size_t len) {
  g_out.clear(); MemIn r; r.p = in; r.n = len; MemOut w; libzpaq::decompress(&r, &w); return 1; }
}
