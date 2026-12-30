// Převod GLB mimo hlavní vlákno, ať stránka při načítání nezamrzne.
import { convert } from "./glb.js";
self.onmessage = (e) => {
  try {
    const m = convert(e.data.buf, e.data.name);
    if (!m.items.length) throw new Error("V souboru GLB není žádný model.");
    self.postMessage({ ok: true, m });
  } catch (err) { self.postMessage({ ok: false, chyba: err?.message || String(err) }); }
};
