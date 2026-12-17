#!/bin/sh
# Builds app/preflate.wasm, app/brunsli.wasm and app/zpaq.wasm from source.
# Needs git and Zig 0.14 (python3 -m pip install ziglang==0.14.0).
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$HERE/../app"
WORK="${WORK:-$HERE/work}"
ZIG="${ZIG:-python3 -m ziglang}"
mkdir -p "$WORK" && cd "$WORK"
get() { [ -d "$1" ] || { git clone -q "$2" "$1" && git -C "$1" checkout -q "$3"; }; }
get preflate https://github.com/deus-libri/preflate 609eefaa96ac6c51d7b1a3fb29e0ed94d0f3623e
get brunsli  https://github.com/google/brunsli     c18b9625ef045b0b89ebb4439ae2339e2160df71
get brotli   https://github.com/google/brotli      717514a67b3f8abf53365d4471a102a60fff8ef5
get zpaq     https://github.com/zpaq/zpaq          9ab539f644e364f0d92e2918b90ce2534c75653f

# preflate: single-threaded (WebAssembly has no threads here)
rm -rf pf && cp -r preflate pf
cp "$HERE/preflate_task_pool.h" pf/support/task_pool.h
printf '#include "task_pool.h"\nTaskPool globalTaskPool;\n' > pf/support/task_pool.cpp
sed -i 's/std::future</pf_future</g; s/std::unique_lock<std::mutex> lock(this->_mutex);/(void)0;/; s/  std::mutex _mutex;//; s/#include <functional>/#include <functional>\n#include <queue>\n#include <memory>/' pf/preflate_decoder.cpp pf/preflate_reencoder.cpp
sed -i 's/#include <queue>/#include <queue>\n#include <memory>/' pf/preflate_decoder.h
cp "$HERE/preflate_api.cpp" pf/wasm_api.cpp
( cd pf && $ZIG c++ -target wasm32-wasi -O2 -s -mexec-model=reactor -fno-exceptions -std=c++17 -I. -Isupport \
  $(ls *.cpp support/*.cpp | grep -v "main\|support_tests\|filestream\|statistical_debug") -o "$OUT/preflate.wasm" )

# brunsli (+ brotli)
mkdir -p bobj gen/brunsli && echo '#define BRUNSLI_EXPORT' > gen/brunsli/brunsli_export.h
for d in common dec enc; do for f in brotli/c/$d/*.c; do $ZIG cc -target wasm32-wasi -Os -Ibrotli/c/include -Ibrotli/c -c "$f" -o "bobj/$d-$(basename "$f" .c).o"; done; done
$ZIG c++ -target wasm32-wasi -Os -s -mexec-model=reactor -fno-exceptions -std=c++17 -Ibrunsli/c/include -Ibrunsli/c -Igen -Ibrotli/c/include \
  brunsli/c/common/*.cc brunsli/c/dec/*.cc brunsli/c/enc/*.cc "$HERE/brunsli_api.cc" bobj/*.o -o "$OUT/brunsli.wasm"

# libzpaq (no JIT)
$ZIG c++ -target wasm32-wasi -O2 -s -mexec-model=reactor -fno-exceptions -Dunix -DNOJIT -std=c++17 -Izpaq \
  zpaq/libzpaq.cpp "$HERE/zpaq_api.cpp" -o "$OUT/zpaq.wasm" -Wl,-z,stack-size=1048576
echo done
