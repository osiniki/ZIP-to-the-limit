import { loadCodecs } from "./codecs-web.js";
import { compressBest, decompressContainer, readUpload, storedZip, bundle } from "./core.js";

let ready = null, base = self.location.href;
const fetchBytes = async (name) => {
  const r = await fetch(new URL(name, base));
  if (!r.ok) throw new Error(name + " " + r.status);
  return new Uint8Array(await r.arrayBuffer());
};
const post = (m, t) => self.postMessage(m, t || []);
const own = (u) => (u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u : u.slice());

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      if (m.base) base = m.base;
      ready = loadCodecs(fetchBytes);
      const { errors } = await ready;
      post({ type: "ready", errors });
      return;
    }
    if (!ready) ready = loadCodecs(fetchBytes);
    const { codecs } = await ready;
    if (m.type === "compress") {
      const data = m.files ? bundle(m.files.map((f) => ({ name: f.name, data: new Uint8Array(f.buf) }))) : new Uint8Array(m.buf);
      if (m.files) post({ type: "progress", phase: "bundled", size: data.length });
      const r = await compressBest(data, m.name, codecs, (p) => post({ type: "progress", ...p }), m.mode);
      const wrapped = own(storedZip(m.name + ".minz", r.container));
      post({ type: "compressed", size: data.length, containerSize: r.container.length, wrappedSize: wrapped.length,
        best: r.best, results: r.results, zipInfo: r.zipInfo, txInfo: r.txInfo, filter: r.filter, name: m.name, flags: r.flags, compare: r.compare, mode: m.mode || "max",
        buf: wrapped.buffer }, [wrapped.buffer]);
    } else if (m.type === "decompress") {
      const container = readUpload(new Uint8Array(m.buf));
      post({ type: "progress", phase: "restore" });
      const r = await decompressContainer(container, codecs, (p) => post({ type: "progress", ...p }));
      const out = own(r.data);
      if (!r.verified) throw new Error("The restored data does not match the original. The file may be damaged");
      post({ type: "restored", name: r.name, size: out.length, method: r.method, hash: r.hash, buf: out.buffer }, [out.buffer]);
    }
  } catch (e) {
    post({ type: "error", message: String((e && e.message) || e) });
  }
};
