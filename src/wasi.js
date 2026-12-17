// Bare-minimum WASI imports for small C/C++ libraries compiled to WebAssembly
// (no files, no environment; output to stdout/stderr is dropped).
export function instantiate(module) {
  let mem;
  const dv = () => new DataView(mem.buffer);
  const wasi = {
    environ_get: () => 0,
    environ_sizes_get: (c, s) => { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
    args_get: () => 0,
    args_sizes_get: (c, s) => { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
    fd_prestat_get: () => 8, // EBADF: no preopened folders
    fd_prestat_dir_name: () => 8,
    fd_fdstat_get: () => 8,
    fd_close: () => 0, fd_seek: () => 8, fd_read: () => 8,
    fd_write: (fd, iovs, n, nw) => {
      let t = 0;
      for (let i = 0; i < n; i++) t += dv().getUint32(iovs + i * 8 + 4, true);
      dv().setUint32(nw, t, true); return 0;
    },
    proc_exit: (code) => { throw new Error("wasm exit " + code); },
    clock_time_get: (id, prec, out) => { dv().setBigUint64(out, BigInt(Date.now()) * 1000000n, true); return 0; },
    random_get: (p, n) => { crypto.getRandomValues(new Uint8Array(mem.buffer, p, n)); return 0; },
  };
  const imports = {};
  for (const imp of WebAssembly.Module.imports(module)) {
    if (imp.module !== "wasi_snapshot_preview1") continue;
    imports[imp.name] = wasi[imp.name] || (() => 52); // ENOSYS
  }
  const i = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imports });
  mem = i.exports.memory;
  if (i.exports._initialize) i.exports._initialize();
  return i.exports;
}
export const put = (x, alloc, u8) => { const p = x[alloc](u8.length); new Uint8Array(x.memory.buffer, p, u8.length).set(u8); return p; };
export const get = (x, p, n) => new Uint8Array(x.memory.buffer, p, n).slice();
