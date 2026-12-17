// 7-Zip wasm wrapper: a fresh instance per run (the compiled module is reused).
const MB = 1 << 20;
const pow2 = (n, lo, hi) => { let p = lo; while (p < n && p < hi) p *= 2; return p; };
export function make7z(factory) {
  async function run(args, inName, inData, outName) {
    const sz = await factory();
    sz.FS.writeFile(inName, inData);
    let code = 0;
    try { sz.callMain(args); } catch (e) { if (e && typeof e.status === "number") code = e.status; else throw e; }
    try { return sz.FS.readFile(outName); }
    catch { throw new Error("7-Zip failed" + (code ? " (" + code + ")" : "")); }
  }
  return {
    xz: {
      // no integrity check inside xz (the container keeps SHA-256);
      // literal-context variants for inputs up to 4MB (one setting in flash), keep the smallest
      // opts.filter: branch-call filter for executables (BCJ, ARM64, ...)
      c: async (u, opts = {}) => {
        const d = pow2(u.length, MB, 32 * MB) / MB;
        const f = opts.filter ? [`-mf=${opts.filter}`] : []; // dictionary never bigger than needed, max 32MB (memory on phones)
        const variants = u.length <= 4 * MB && !opts.fast ? ["lc=3:lp=0:pb=2", "lc=4:lp=0:pb=0", "lc=1:lp=1:pb=1"] : ["lc=3:lp=0:pb=2"];
        let best = null;
        for (const v of variants) {
          const r = await run(["a", "-txz", "-mx9", "-mcrc=0", ...f, `-m0=LZMA2:d=${d}m:fb=273:mc=1000000:${v}`, "-mmt=1", "/o.xz", "/d"], "/d", u, "/o.xz");
          if (!best || r.length < best.length) best = r;
        }
        return best;
      },
      d: (u) => run(["e", "-y", "-o/x", "/i.xz"], "/i.xz", u, "/x/i"),
    },
    bzip2: {
      // Burrows-Wheeler transform (block sorting); 900k blocks
      c: (u) => run(["a", "-tbzip2", "-mx9", "-mmt=1", "/o.bz2", "/d"], "/d", u, "/o.bz2"),
      d: (u) => run(["e", "-y", "-o/x", "/i.bz2"], "/i.bz2", u, "/x/i"),
    },
    ppmd: {
      // PPMd is fast, so try a few model orders and keep the smallest
      c: async (u) => {
        const mem = pow2(u.length * 6, 32 * MB, 128 * MB) / MB; // at most 128 MB (phones)
        let best = null;
        for (const o of [6, 10, 16, 24]) {
          const r = await run(["a", "-t7z", `-m0=PPMd:mem=${mem}m:o=${o}`, "-mhc=off", "-mtm=off", "-mtc=off", "-mta=off", "-mtr=off", "/o.7z", "/d"], "/d", u, "/o.7z");
          if (!best || r.length < best.length) best = r;
        }
        return best;
      },
      d: (u) => run(["e", "-y", "-o/x", "/i.7z"], "/i.7z", u, "/x/d"),
    },
  };
}
