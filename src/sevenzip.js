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
    catch { throw new Error("7-Zipの処理に失敗しました" + (code ? "（" + code + "）" : "")); }
  }
  return {
    xz: {
      c: (u) => {
        const d = pow2(u.length, MB, 32 * MB) / MB; // dictionary never bigger than needed, max 32MB (memory on phones)
        return run(["a", "-txz", "-mx9", `-m0=LZMA2:d=${d}m:fb=273:mc=1000000`, "-mmt=1", "/o.xz", "/d"], "/d", u, "/o.xz");
      },
      d: (u) => run(["e", "-y", "-o/x", "/i.xz"], "/i.xz", u, "/x/i"),
    },
    ppmd: {
      // PPMd is fast, so try a few model orders and keep the smallest
      c: async (u) => {
        const mem = pow2(u.length * 6, 32 * MB, 192 * MB) / MB;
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
