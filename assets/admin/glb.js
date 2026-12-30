// Převod GLB z DEHNplanu na lehký model pro prohlížeč.
// DEHNplan do GLB ukládá i starší verze překreslených vodičů, ty se tu vyřadí.
const TYPES = {5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array};
const SIZE = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4};
const ID = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];

function mul(a, b) { // sloupcové matice, a*b
  const r = new Array(16);
  for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + i] * b[c * 4 + k];
    r[c * 4 + i] = s;
  }
  return r;
}
function local(n) {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [a, b, c] = n.scale || [1, 1, 1], [t, u, v] = n.translation || [0, 0, 0];
  return [(1-2*(y*y+z*z))*a, 2*(x*y+z*w)*a, 2*(x*z-y*w)*a, 0, 2*(x*y-z*w)*b, (1-2*(x*x+z*z))*b, 2*(y*z+x*w)*b, 0,
    2*(x*z+y*w)*c, 2*(y*z-x*w)*c, (1-2*(x*x+y*y))*c, 0, t, u, v, 1];
}
const b64 = a => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
export const unb64 = (s, T) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < u.length; i++) u[i] = b.charCodeAt(i); return new T(u.buffer); };

const LAYER = l => /STAVAJIC/i.test(l) ? 'Stávající hromosvod' : /OKOL/i.test(l) ? 'Okolní budovy' : /ANT|TECH|STOZ|STROJ_|VZT|JEDN/i.test(l) ? 'Antény a technika' : 'Budova';

export function convert(buf, name) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('Tohle není soubor GLB.');
  const jl = dv.getUint32(12, true), g = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
  const nejde = (g.extensionsRequired || []).filter(x => /draco|meshopt/i.test(x));
  if (nejde.length) throw new Error('Soubor GLB je komprimovaný (' + nejde.join(', ') + '), to prohlížeč neumí. Ulož ho bez komprese.');
  if (!g.nodes || !g.meshes) throw new Error('V souboru GLB není žádný model.');
  const bin = 20 + jl + 8, N = g.nodes;
  const acc = i => {
    const a = g.accessors[i], v = g.bufferViews[a.bufferView], T = TYPES[a.componentType], c = SIZE[a.type];
    const off = bin + (v.byteOffset || 0) + (a.byteOffset || 0), st = v.byteStride || T.BYTES_PER_ELEMENT * c;
    if (st === T.BYTES_PER_ELEMENT * c) return new T(buf.slice(off, off + a.count * st));
    const out = new T(a.count * c);
    for (let k = 0; k < a.count; k++) out.set(new T(buf.slice(off + k * st, off + k * st + T.BYTES_PER_ELEMENT * c)), k * c);
    return out;
  };
  const props = n => Object.fromEntries((n.extras?.properties || []).map(p => [p.name, p.value]));
  // glTF má Y nahoru, prohlížeč pracuje se Z nahoru jako CAD
  const UP = [1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,0,1];
  const items = [];
  const collect = (i, m, it) => {
    const n = N[i], w = mul(m, local(n));
    if (n.mesh !== undefined) for (const p of g.meshes[n.mesh].primitives) if ((p.mode ?? 4) === 4) it.parts.push({p, w});
    for (const k of n.children || []) collect(k, w, it);
  };
  const walk = (i, m, path) => {
    const n = N[i], nm = n.name || '', pr = props(n), code = /^(\d{6}): (.*)/.exec(nm);
    const leaf = code || pr['entity.type'] || (n.mesh !== undefined);
    if (leaf) {
      const c = code ? props(N[(n.children || [])[0]] || {}) : pr;
      const it = {parts: [], code: code ? code[1] : '', name: code ? code[2] : (pr['entity.type'] || nm.split('_')[0]), layer: c['entity.layer'] || '',
        len: (c['buildingsystems.kernel.flowsegment.length'] || 0) / 1000, cable: c['entityType'] === 'CableSegment', order: i};
      const P = path.join('/');
      it.cat = /Bod úderu|Křivka úderu/.test(it.name) ? 'Body úderu blesku'
        : /dostatečné vzdálenosti/.test(it.name) ? 'Dostatečná vzdálenost s' : /oblasti koncovky/.test(it.name) ? 'Koncovky HVI'
        : /Chráněný objem/.test(it.name) ? 'Chráněný prostor' : /Riziková oblast|obrys budovy/.test(it.name) ? 'Obrysy pro výpočet'
        : /Zemnic/.test(P) ? 'Uzemnění' : it.code && /HVI long|HVI light|HVI power/i.test(it.name) && it.cable ? 'HVI vodiče'
        : it.cable ? 'Dráty a svody' : /Jímac/.test(P) ? 'Jímače'
        : /Ochrana|ochrana/.test(P) ? 'Držáky a svorky' : /Rozpěrka/.test(it.name) ? 'Držáky a svorky' : LAYER(it.layer);
      collect(i, m, it);
      if (it.parts.length) items.push(it);
      return;
    }
    const w = mul(m, local(n));
    for (const k of n.children || []) walk(k, w, [...path, nm]);
  };
  for (const r of g.scenes[g.scene || 0].nodes) walk(r, UP, []);

  // body prvku ve světě
  const pos = (it) => it.parts.map(({p, w}) => {
    const v = acc(p.attributes.POSITION), o = new Float32Array(v.length);
    for (let k = 0; k < v.length; k += 3) for (let a = 0; a < 3; a++) o[k + a] = w[a] * v[k] + w[4 + a] * v[k + 1] + w[8 + a] * v[k + 2] + w[12 + a];
    const nr = p.attributes.NORMAL === undefined ? null : acc(p.attributes.NORMAL), q = nr && new Int8Array(v.length);
    if (nr) for (let k = 0; k < v.length; k += 3) { const t = [0, 1, 2].map(a => w[a] * nr[k] + w[4 + a] * nr[k + 1] + w[8 + a] * nr[k + 2]), l = Math.hypot(...t) || 1; t.forEach((e, a) => q[k + a] = Math.round(e / l * 127)); }
    const ix = p.indices === undefined ? Uint32Array.from({length: v.length / 3}, (_, k) => k) : Uint32Array.from(acc(p.indices));
    return {o, q, ix, m: p.material ?? -1};
  });
  let ghosts = 0;
  const seen = new Map();
  for (const it of items) if (it.cable) {
    it.geo = pos(it);
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const {o} of it.geo) for (let k = 0; k < o.length; k++) { lo[k % 3] = Math.min(lo[k % 3], o[k]); hi[k % 3] = Math.max(hi[k % 3], o[k]); }
    if (Math.max(...lo.map(Math.abs), ...hi.map(Math.abs)) < 1.02 && it.len <= 1.001) { it.dead = 1; ghosts++; continue; }
    it.lo = lo; it.hi = hi;
    const key = [it.code, it.len.toFixed(2), ...lo.map(x => x.toFixed(2)), ...hi.map(x => x.toFixed(2))].join();
    if (seen.has(key)) { seen.get(key).dead = 1; ghosts++; }
    seen.set(key, it);
  }
  const cab = items.filter(i => i.cable && !i.dead).sort((a, b) => a.order - b.order);
  // Vzorky po 5 cm a mřížka po 3 cm se počítají jen u vodičů, které se s novějším vodičem stejného typu vůbec potkávají.
  const R = .03, KM = 4096, H = (x, y, z) => ((x + 2048) * KM + y + 2048) * KM + z + 2048;
  const vzorky = (it) => {
    if (it.s) return it.s;
    const u = new Map();
    for (const {o, ix} of it.geo) for (let k = 0; k < ix.length; k++) {
      const a = ix[k] * 3, b = ix[k % 3 === 2 ? k - 2 : k + 1] * 3, dx = o[b] - o[a], dy = o[b + 1] - o[a + 1], dz = o[b + 2] - o[a + 2];
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / .05));
      for (let t = 0; t < n; t++) {
        const p = [o[a] + dx * t / n, o[a + 1] + dy * t / n, o[a + 2] + dz * t / n];
        u.set((Math.round(p[0] * 200) * 262144 + Math.round(p[1] * 200)) * 262144 + Math.round(p[2] * 200), p);
      }
    }
    return it.s = [...u.values()];
  };
  const mrizka = (it) => {
    if (it.h) return it.h;
    it.h = new Map();
    for (const p of vzorky(it)) { const h = H(Math.floor(p[0] / R), Math.floor(p[1] / R), Math.floor(p[2] / R)), c = it.h.get(h); if (c) c.push(p); else it.h.set(h, [p]); }
    return it.h;
  };
  for (let a = 0; a < cab.length; a++) {
    const A = cab[a];
    if (A.len < 1.05) continue;
    for (let b = a + 1; b < cab.length; b++) {
      const B = cab[b];
      if (B.code !== A.code || [0, 1, 2].some(k => A.lo[k] > B.hi[k] + R || B.lo[k] > A.hi[k] + R)) continue;
      const S = vzorky(A), blizko = S.filter(p => p[0] > B.lo[0] - R && p[0] < B.hi[0] + R && p[1] > B.lo[1] - R && p[1] < B.hi[1] + R && p[2] > B.lo[2] - R && p[2] < B.hi[2] + R);
      if (blizko.length / S.length <= .17) continue;
      const G = mrizka(B);
      let hit = 0;
      out: for (const p of blizko) {
        const x = Math.floor(p[0] / R), y = Math.floor(p[1] / R), z = Math.floor(p[2] / R);
        for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) {
          const c = G.get(H(x + i, y + j, z + k));
          if (c) for (const q of c) if ((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 < R * R) { hit++; continue out; }
        }
      }
      if (hit / S.length > .17) { A.dead = 1; ghosts++; break; }
    }
  }
  // sloučení podle kategorie a barvy
  const groups = new Map(), list = [];
  for (const it of items) {
    if (it.dead) continue;
    const id = list.length, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const e of it.geo || pos(it)) {
      const mt = g.materials?.[e.m] || {}, c = mt.pbrMetallicRoughness?.baseColorFactor || [.7, .7, .7, 1], key = it.cat + '|' + c.join();
      if (!groups.has(key)) groups.set(key, {cat: it.cat, c, P: [], Q: [], I: [], r: [], n: 0, t: 0});
      const G = groups.get(key);
      for (let k = 0; k < e.o.length; k++) { lo[k % 3] = Math.min(lo[k % 3], e.o[k]); hi[k % 3] = Math.max(hi[k % 3], e.o[k]); }
      G.P.push(e.o); G.Q.push(e.q || new Int8Array(e.o.length)); G.I.push(e.ix.map(x => x + G.n)); G.n += e.o.length / 3;
      G.t += e.ix.length / 3; G.r.push(G.t, id);
    }
    list.push({n: it.name, k: it.code, c: it.cat, y: it.layer, l: +it.len.toFixed(3), b: [...lo, ...hi].map(x => +x.toFixed(3))});
  }
  const join = (T, a) => { const r = new T(a.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length; } return r; };
  const out = [...groups.values()].map(G => ({cat: G.cat, c: G.c.map(x => +x.toFixed(4)), p: b64(join(Float32Array, G.P)), q: /HVI|Dráty|Uzem/.test(G.cat) ? b64(join(Int8Array, G.Q)) : '', i: b64(join(Uint32Array, G.I)), r: G.r}));
  return {v: 1, name, ghosts, items: list, groups: out, tris: [...groups.values()].reduce((s, G) => s + G.t, 0)};
}
