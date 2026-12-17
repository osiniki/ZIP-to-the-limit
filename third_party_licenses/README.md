# 同梱しているライブラリ

| ライブラリ | 使いみち | ライセンス |
|---|---|---|
| [7z-wasm](https://github.com/use-strict/7z-wasm)（7-Zip 24.09） | XZ・PPMd・bzip2 の圧縮と解凍（`app/7zz.wasm`） | GNU LGPL＋unRAR の制限（`7-Zip.txt`, `7-Zip-unRAR.txt`） |
| [brotli-wasm](https://github.com/httptoolkit/brotli-wasm) | Brotli（`app/brotli.wasm`） | Apache-2.0（`brotli-wasm.txt`） |
| [@bokuweb/zstd-wasm](https://github.com/bokuweb/zstd-wasm)（Zstandard） | Zstandard（`app/zstd.wasm`） | MIT（Zstandard 本体は BSD） |
| [fflate](https://github.com/101arrowz/fflate) | Deflate と Zip の読み書き | MIT（`fflate.txt`） |
| [pako](https://github.com/nodeca/pako) 1.0 と 2 以降 | Zip の中の Deflate を元どおりに作り直す | MIT・Zlib（`pako.txt`） |
| [preflate](https://github.com/deus-libri/preflate) | 圧縮済みの Deflate をほどき、元どおりに作り直す（`app/preflate.wasm`） | Apache-2.0（`preflate.txt`） |
| [brunsli](https://github.com/google/brunsli) と [Brotli](https://github.com/google/brotli) | JPEG を画質そのままで詰め直す（`app/brunsli.wasm`） | MIT（`brunsli.txt`, `brotli.txt`） |
| [libzpaq](https://github.com/zpaq/zpaq) と libdivsufsort | ZPAQ（`app/zpaq.wasm`） | パブリックドメイン・MIT（`libzpaq.txt`） |
