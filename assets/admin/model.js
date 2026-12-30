/* 3D prohlížeč modelů GLB (hlavně z DEHNplanu) – otevírá se z Kanceláře stejně jako PDF.
   Adresa: model.html#u=<podepsaný odkaz>&n=<název>. Bez adresy nabídne naposledy otevřené modely a soubor ze zařízení. */
import {
  BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, EdgesGeometry, HemisphereLight, LineBasicMaterial, LineSegments,
  Mesh, MeshLambertMaterial, OrbitControls, PerspectiveCamera, Plane, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from "../vendor/three/three.js";
import { unb64 } from "./glb.js";

const ZDROJ = "https://mkfnxysnamantwyftjbk.supabase.co/storage/v1/object/sign/agent-soubory/";
const PORADI = ["HVI vodiče", "Dráty a svody", "Jímače", "Držáky a svorky", "Uzemnění", "Dostatečná vzdálenost s", "Koncovky HVI", "Chráněný prostor", "Stávající hromosvod", "Antény a technika", "Budova", "Okolní budovy", "Body úderu blesku", "Obrysy pro výpočet"];
const TENKE = new Set(["HVI vodiče", "Dráty a svody", "Uzemnění"]);
const HROMOSVOD = new Set(["HVI vodiče", "Dráty a svody", "Jímače", "Držáky a svorky", "Uzemnění"]);
// průhledné objemy z výpočtu: jen se zobrazují, klepnutí jde skrz ně na prvek uvnitř
const OBJEMY = new Map([["Dostatečná vzdálenost s", 0.3], ["Koncovky HVI", 0.35], ["Chráněný prostor", 0.16]]);
const SKRYTE_NA_ZACATKU = ["Body úderu blesku", "Obrysy pro výpočet"];
const VEDLEJSI = new Set(["Okolní budovy", ...SKRYTE_NA_ZACATKU, ...OBJEMY.keys()]);
const MAX_ULOZENO = 6;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const cislo = (x, d = 2) => (Math.abs(x) < 0.5 * 10 ** -d ? 0 : x).toLocaleString("cs-CZ", { minimumFractionDigits: d, maximumFractionDigits: d });
const m = (x, d = 2) => `${cislo(x, d)} m`;

/* ------------------------------------------------------------ uložené modely (jen v tomhle zařízení) */
const sklad = {
  otevri() {
    return new Promise((ok, ne) => {
      const r = indexedDB.open("fvsol-modely", 1);
      r.onupgradeneeded = () => { r.result.createObjectStore("seznam", { keyPath: "id" }); r.result.createObjectStore("data"); };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ne(r.error);
    });
  },
  async delej(mode, fn) {
    const db = await this.otevri();
    try {
      return await new Promise((ok, ne) => {
        const t = db.transaction(["seznam", "data"], mode);
        const v = fn(t.objectStore("seznam"), t.objectStore("data"));
        t.oncomplete = () => ok(v?.result);
        t.onerror = t.onabort = () => ne(t.error);
      });
    } finally { db.close(); }
  },
  async seznam() { try { return (await this.delej("readonly", (s) => s.getAll())).sort((a, b) => b.cas - a.cas); } catch { return []; } },
  async nacti(id) { return this.delej("readonly", (_s, d) => d.get(id)); },
  async smaz(id) { try { await this.delej("readwrite", (s, d) => { s.delete(id); d.delete(id); }); } catch { /* */ } },
  async uloz(model) {
    try {
      const id = model.name;
      await this.delej("readwrite", (s, d) => { s.put({ id, nazev: model.name, cas: Date.now(), prvku: model.items.length }); d.put(model, id); });
      for (const x of (await this.seznam()).slice(MAX_ULOZENO)) await this.smaz(x.id);
    } catch { /* plné nebo zakázané úložiště – model se jen neuloží */ }
  },
};

/* ------------------------------------------------------------ scéna */
const platno = $("platno");
let renderer;
const scena = new Scene();
scena.background = new Color(0xeef0f2);
const kamera = new PerspectiveCamera(40, 1, 0.1, 5000);
kamera.up.set(0, 0, 1);
scena.add(new HemisphereLight(0xffffff, 0x9aa0a6, 2.1));
const slunce = new DirectionalLight(0xffffff, 1.7);
scena.add(slunce, slunce.target);
const rovina = new Plane(new Vector3(0, 0, -1), 1e9);
const pixel = { value: 0 }; // velikost jednoho bodu obrazovky ve vzdálenosti 1 m
let ovladani, model = null, site = [], oznaceni = [], box = null, celek = null, volno = 1, naplanovano = false;
const skryte = new Set();
const stav = { panel: null, prvek: null, kod: null, mereni: false, body: [], rez: null };

function kresli() {
  if (naplanovano || !renderer) return;
  naplanovano = true;
  requestAnimationFrame(() => {
    naplanovano = false;
    const hybe = ovladani.update();
    const d = kamera.position.distanceTo(ovladani.target);
    const r = celek ? celek.r * 2 + kamera.position.distanceTo(celek.s) : 5000;
    kamera.near = Math.max(0.03, d / 60);
    kamera.far = Math.max(r, d * 2);
    kamera.updateProjectionMatrix();
    slunce.position.copy(kamera.position).add(new Vector3(0, 0, d * 0.6));
    slunce.target.position.copy(ovladani.target);
    renderer.render(scena, kamera);
    kresliKotu();
    if (hybe) kresli();
  });
}

function velikost() {
  if (!renderer) return;
  const w = platno.clientWidth, h = platno.clientHeight;
  if (!w || !h) return;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(w, h, false);
  kamera.aspect = w / h;
  // otevřený panel zakrývá levý kraj – střed obrazu se posune do volné části
  const sirka = stav.panel && w > 740 ? 362 : 0;
  volno = (w - sirka) / w;
  if (sirka) kamera.setViewOffset(w, h, -sirka / 2, 0, w, h);
  else kamera.clearViewOffset();
  kamera.updateProjectionMatrix();
  pixel.value = (2 * Math.tan((kamera.fov * Math.PI) / 360)) / h;
  kresli();
}

// Vodič má 8 mm – z dálky by zmizel. Povrch se proto na obrazovce rozšíří aspoň o kousek bodu.
function rozsir(mat, bodu) {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uPixel = pixel;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uPixel;\nattribute vec3 smer;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>\ntransformed += smer * uPixel * ${bodu.toFixed(2)} * max(0.0, -(modelViewMatrix * vec4(position, 1.0)).z);`);
  };
  mat.customProgramCacheKey = () => `rozsir${bodu}`;
  return mat;
}

function geometrie(p, q, i) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(p, 3));
  if (q) g.setAttribute("smer", new BufferAttribute(q, 3, true));
  g.setIndex(new BufferAttribute(i, 1));
  return g;
}

function uklid(o) { scena.remove(o); o.geometry.dispose(); o.material.dispose(); }

function postav(data) {
  site.forEach((s) => { uklid(s.mesh); if (s.hrany) uklid(s.hrany); });
  zrusOznaceni();
  site = [];
  skryte.clear();
  model = data;
  Object.assign(stav, { panel: null, prvek: null, kod: null, mereni: false, body: [], rez: null });
  rovina.constant = 1e9;
  for (const g of data.groups) {
    const p = unb64(g.p, Float32Array), i = unb64(g.i, Uint32Array), q = g.q ? unb64(g.q, Int8Array) : null;
    const [r, gg, b] = g.c, objem = OBJEMY.has(g.cat), a = OBJEMY.get(g.cat) ?? g.c[3] ?? 1;
    const mat = new MeshLambertMaterial({ color: new Color().setRGB(r, gg, b, "srgb"), side: DoubleSide, flatShading: true, clippingPlanes: [rovina], transparent: a < 1, opacity: a, depthWrite: a >= 1, polygonOffset: !q, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    if (q) rozsir(mat, 0.9);
    const mesh = new Mesh(geometrie(p, q, i), mat);
    mesh.geometry.computeBoundingSphere();
    const s = { mesh, cat: g.cat, r: g.r, p, q, i, hrany: null };
    mesh.userData.s = s;
    scena.add(mesh);
    if (!q && !objem && g.cat !== "Body úderu blesku" && i.length / 3 < 40000) {
      const tmava = r + gg + b < 0.5;
      s.hrany = new LineSegments(new EdgesGeometry(mesh.geometry, 28), new LineBasicMaterial({ color: tmava ? 0x6b7278 : 0x33383d, transparent: true, opacity: g.cat === "Okolní budovy" ? 0.25 : 0.55, clippingPlanes: [rovina] }));
      scena.add(s.hrany);
    }
    site.push(s);
  }
  if (data.items.some((x) => !VEDLEJSI.has(x.c))) SKRYTE_NA_ZACATKU.forEach((c) => skryte.add(c));
  const hlavni = data.items.filter((x) => !VEDLEJSI.has(x.c));
  box = obalka(hlavni.length ? hlavni : data.items);
  // záběr podle hlavní budovy, ať ho nerozhodí drát na sousedním domě
  const dum = data.items.filter((x) => x.c === "Budova");
  if (dum.length) { const d = obalka(dum); [0, 1].forEach((k) => { box[k] = Math.max(box[k], d[k] - 3); box[k + 3] = Math.min(box[k + 3], d[k + 3] + 3); }); }
  celek = koule(obalka(data.items));
  viditelnost();
  pohled("iso", true);
}

function obalka(items) {
  const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
  for (const x of items) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], x.b[k]); b[k + 3] = Math.max(b[k + 3], x.b[k + 3]); }
  return b;
}
const koule = (b) => ({ s: new Vector3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2), r: Math.max(0.05, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2) });

function viditelnost() {
  for (const s of site) {
    s.mesh.visible = !skryte.has(s.cat);
    if (s.hrany) s.hrany.visible = s.mesh.visible;
  }
  kresli();
}

/* ------------------------------------------------------------ pohledy */
const SMERY = { iso: [-0.55, -0.9, 0.62], shora: [0, -0.0005, 1], s: [0, 1, 0.12], j: [0, -1, 0.12], v: [1, 0, 0.12], z: [-1, 0, 0.12] };
// kamera se postaví tak, aby se do obrazu vešly všechny rohy obálky
function zaber(b, smer) {
  const k = koule(b), n = smer.clone().normalize();
  const vpravo = new Vector3().crossVectors(kamera.up, n).normalize(), nahoru = new Vector3().crossVectors(n, vpravo);
  const ty = Math.tan((kamera.fov * Math.PI) / 360) * 0.88, tx = ty * kamera.aspect * volno;
  let d = 0.5;
  for (let i = 0; i < 8; i++) {
    const v = new Vector3(b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]).sub(k.s);
    d = Math.max(d, v.dot(n) + Math.max(Math.abs(v.dot(vpravo)) / tx, Math.abs(v.dot(nahoru)) / ty));
  }
  ovladani.target.copy(k.s);
  kamera.position.copy(k.s).addScaledVector(n, d);
  ovladani.update();
  kresli();
}
function pohled(v) { zaber(box, new Vector3(...SMERY[v])); }
function najed(items) {
  const b = obalka(items), smer = kamera.position.clone().sub(ovladani.target);
  const r = koule(b).r;
  if (r < 1.5) for (let k = 0; k < 3; k++) { b[k] -= 1; b[k + 3] += 1; }
  zaber(b, smer);
}

/* ------------------------------------------------------------ výběr prvku */
function prvekTroj(s, troj) { // r = [konec, prvek, konec, prvek, …]
  let a = 0, b = s.r.length / 2 - 1;
  while (a < b) { const c = (a + b) >> 1; if (troj < s.r[c * 2]) b = c; else a = c + 1; }
  return s.r[a * 2 + 1];
}

const paprsek = new Raycaster();
function zasah(x, y) {
  const w = platno.clientWidth, h = platno.clientHeight, cile = site.filter((s) => s.mesh.visible && !(OBJEMY.has(s.cat) && !(stav.mereni && s.cat === "Dostatečná vzdálenost s"))).map((s) => s.mesh);
  const jeden = (dx, dy) => {
    paprsek.setFromCamera(new Vector2(((x + dx) / w) * 2 - 1, 1 - ((y + dy) / h) * 2), kamera);
    return paprsek.intersectObjects(cile, false).find((z) => rovina.distanceToPoint(z.point) >= 0);
  };
  const stred = jeden(0, 0);
  if (stred && HROMOSVOD.has(stred.object.userData.s.cat)) return stred;
  // tenký vodič se prstem netrefí přesně – zkusit okolí, ale nebrat nic, co je schované hluboko za plochou
  let nej = null;
  for (const [r, n] of [[5, 6], [11, 10]]) {
    for (let k = 0; k < n; k++) {
      const z = jeden(r * Math.cos((k / n) * 6.283), r * Math.sin((k / n) * 6.283));
      if (z && HROMOSVOD.has(z.object.userData.s.cat) && (!stred || z.distance < stred.distance * 1.05 + 0.5) && (!nej || z.distance < nej.distance)) nej = z;
    }
    if (nej) return nej;
  }
  return stred || null;
}

function zrusOznaceni() { oznaceni.forEach(uklid); oznaceni = []; }
function oznac(ids) {
  zrusOznaceni();
  const chci = new Set(ids);
  for (const s of site) {
    const kusy = [];
    for (let k = 0, od = 0; k < s.r.length; od = s.r[k], k += 2) if (chci.has(s.r[k + 1])) kusy.push(s.i.subarray(od * 3, s.r[k] * 3));
    if (!kusy.length || !s.mesh.visible) continue;
    const i = new Uint32Array(kusy.reduce((a, x) => a + x.length, 0));
    let o = 0;
    for (const x of kusy) { i.set(x, o); o += x.length; }
    const mat = new MeshLambertMaterial({ color: 0xd63447, emissive: 0x8a1020, side: DoubleSide, clippingPlanes: [rovina], polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    if (s.q) rozsir(mat, 2);
    else mat.flatShading = true;
    const mesh = new Mesh(geometrie(s.p, s.q, i), mat);
    mesh.frustumCulled = false;
    scena.add(mesh);
    oznaceni.push(mesh);
  }
  kresli();
}

function vyber(id) {
  stav.prvek = id;
  stav.kod = null;
  if (id == null) zrusOznaceni(); else oznac([id]);
  kresli();
  info();
}

function info() {
  const el = $("info");
  if (stav.mereni) {
    const [a, b] = stav.body;
    if (a && b) {
      const d = b.clone().sub(a);
      el.innerHTML = `<h2>${m(d.length(), 3)}</h2><p>vodorovně ${m(Math.hypot(d.x, d.y), 3)}, svisle ${m(Math.abs(d.z), 3)}</p><p class="m-sub">V–Z ${m(Math.abs(d.x), 3)}, S–J ${m(Math.abs(d.y), 3)}</p>
        <div class="m-akce"><button type="button" data-a="mer-znovu">Nové měření</button><button type="button" data-a="mer-konec">Hotovo</button></div>`;
    } else {
      el.innerHTML = `<p>${a ? "Klepni na druhý bod." : "Klepni na první bod."} Bod se přichytí na nejbližší roh.</p><div class="m-akce"><button type="button" data-a="mer-konec">Zrušit měření</button></div>`;
    }
    el.hidden = false;
    return;
  }
  const x = stav.prvek == null ? null : model.items[stav.prvek];
  el.hidden = !x;
  if (!x) return;
  const [x0, y0, z0, x1, y1, z1] = x.b;
  el.innerHTML = `<button type="button" class="m-zavri" data-a="zavri-info" aria-label="Zavřít">×</button>
    <h2>${esc(x.k ? x.n : x.y || x.n)}</h2>
    <p>${[x.k ? `č. ${esc(x.k)}` : "", esc(x.c)].filter(Boolean).join(", ")}</p>
    <dl>${x.l ? `<div><dt>Délka</dt><dd>${m(x.l)}</dd></div>` : `<div><dt>Rozměr</dt><dd>${cislo(x1 - x0)} × ${cislo(y1 - y0)} × ${m(z1 - z0)}</dd></div>`}
      <div><dt>Výška</dt><dd>${z1 - z0 < 0.02 ? m((z0 + z1) / 2) : `${cislo(z0)} až ${m(z1)}`}</dd></div></dl>
    <div class="m-akce"><button type="button" data-a="najed">Přiblížit</button>${x.k ? `<button type="button" data-a="stejne">Všechny tohoto typu</button>` : `<button type="button" data-a="skryj">Skrýt vrstvu</button>`}</div>`;
}

/* ------------------------------------------------------------ měření */
function chyt(z) { // nejbližší roh trefeného trojúhelníku, když je na obrazovce blízko
  const s = z.object.userData.s, w = platno.clientWidth, h = platno.clientHeight;
  const naObr = (v) => { const p = v.clone().project(kamera); return [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h]; };
  const [px, py] = naObr(z.point);
  let nej = z.point.clone(), min = 20;
  for (const k of [z.face.a, z.face.b, z.face.c]) {
    const v = new Vector3(s.p[k * 3], s.p[k * 3 + 1], s.p[k * 3 + 2]), [x, y] = naObr(v), d = Math.hypot(x - px, y - py);
    if (d < min && rovina.distanceToPoint(v) >= 0) { min = d; nej = v; }
  }
  return nej;
}

function kresliKotu() {
  const el = $("kota");
  const body = stav.mereni ? stav.body : [];
  el.hidden = !body.length;
  if (!body.length) return;
  const w = platno.clientWidth, h = platno.clientHeight;
  const o = body.map((v) => { const p = v.clone().project(kamera); return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, ok: p.z < 1 }; });
  if (o.some((p) => !p.ok)) { el.hidden = true; return; }
  const [a, b] = o;
  el.innerHTML = `<svg width="${w}" height="${h}" aria-hidden="true">${b ? `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>` : ""}${o.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="5"/>`).join("")}</svg>
    ${b ? `<span style="left:${(a.x + b.x) / 2}px;top:${(a.y + b.y) / 2}px">${m(stav.body[0].distanceTo(stav.body[1]), 3)}</span>` : ""}`;
}

function klepnuti(x, y) {
  if (!model) return;
  const z = zasah(x, y);
  if (stav.mereni) {
    if (!z) return;
    if (stav.body.length > 1) stav.body = [];
    stav.body.push(chyt(z));
    info();
    return kresli();
  }
  vyber(z ? prvekTroj(z.object.userData.s, z.faceIndex) : null);
}

/* ------------------------------------------------------------ panely */
const serazene = () => [...new Set(model.items.map((x) => x.c))].sort((a, b) => (PORADI.indexOf(a) + 99) % 99 - (PORADI.indexOf(b) + 99) % 99);
const kus = (n) => `${n.toLocaleString("cs-CZ")} ks`;

function kusovnik() {
  const t = new Map();
  model.items.forEach((x, id) => {
    if (!x.k) return;
    if (!t.has(x.k)) t.set(x.k, { k: x.k, n: x.n, c: x.c, ids: [], l: 0 });
    const r = t.get(x.k);
    r.ids.push(id);
    r.l += x.l;
  });
  return [...t.values()].sort((a, b) => PORADI.indexOf(a.c) - PORADI.indexOf(b.c) || a.k.localeCompare(b.k));
}

function panel() {
  const el = $("panel"), p = stav.panel;
  document.querySelectorAll("#nastroje [data-p]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.p === p || (b.dataset.p === "mereni" && stav.mereni))));
  el.hidden = !p;
  el.parentElement.classList.toggle("m-spanelem", !!p);
  velikost();
  if (!p) return;
  const hlava = (t) => `<div class="m-ph"><h2>${t}</h2><button type="button" class="m-zavri" data-a="zavri-panel" aria-label="Zavřít">×</button></div>`;
  if (p === "vrstvy") {
    el.innerHTML = hlava("Vrstvy") + `<ul class="m-vrstvy">${serazene().map((c) => `<li><label><input type="checkbox" data-vrstva="${esc(c)}" ${skryte.has(c) ? "" : "checked"}><span>${esc(c)}</span></label><button type="button" data-a="jen" data-c="${esc(c)}">Jen tohle</button></li>`).join("")}</ul>
      <div class="m-akce"><button type="button" data-a="vse">Zobrazit vše</button>${serazene().some((c) => HROMOSVOD.has(c)) ? `<button type="button" data-a="jen-lps">Jen hromosvod</button>` : ""}</div>`;
  } else if (p === "kusovnik") {
    const r = kusovnik();
    el.innerHTML = hlava("Kusovník z modelu") + (r.length ? `<ul class="m-kusy">${r.map((x) => {
      const ot = stav.kod === x.k;
      return `<li><button type="button" class="m-radek" data-a="kod" data-kod="${esc(x.k)}" aria-expanded="${ot}"><span><b>${esc(x.k)}</b> ${esc(x.n)}</span><span class="m-poc">${x.l ? m(x.l, 1) : kus(x.ids.length)}</span></button>${ot && x.l ? `<ol class="m-delky">${x.ids.map((id) => ({ id, l: model.items[id].l })).sort((a, b) => b.l - a.l).map((d) => `<li><button type="button" data-a="prvek" data-id="${d.id}" ${stav.prvek === d.id ? 'aria-current="true"' : ""}>${m(d.l)}</button></li>`).join("")}</ol>` : ""}</li>`;
    }).join("")}</ul>` : `<p class="m-sub">Model neobsahuje součásti s číslem výrobku.</p>`)
      + `<p class="m-sub">Spočítáno z modelu. Objednávej podle kusovníku z DEHNplanu.${model.ghosts ? ` Vynecháno ${model.ghosts} starších verzí překreslených vodičů, které v souboru zůstaly.` : ""}</p>`;
  } else if (p === "rez") {
    const h = stav.rez ?? box[5];
    el.innerHTML = hlava("Řez ve výšce") + `<label class="m-rez"><input type="range" id="rez" min="${box[2].toFixed(2)}" max="${(box[5] + 0.05).toFixed(2)}" step="0.05" value="${h}" aria-label="Výška řezu"><output id="rez-v">${stav.rez == null ? "bez řezu" : m(h)}</output></label>
      <div class="m-akce"><button type="button" data-a="rez-zrus">Zrušit řez</button></div>`;
  }
}

function rez(h) {
  stav.rez = h;
  rovina.constant = h == null ? 1e9 : h;
  kresli();
}

function akce(t) {
  const a = t.dataset.a;
  switch (a) {
    case "zavri-info": return vyber(null);
    case "zavri-panel": stav.panel = null; return panel();
    case "najed": return najed([model.items[stav.prvek]]);
    case "stejne": stav.panel = "kusovnik"; return ukazKod(model.items[stav.prvek].k, true);
    case "skryj": skryte.add(model.items[stav.prvek].c); vyber(null); viditelnost(); return panel();
    case "kod": return ukazKod(t.dataset.kod, stav.kod !== t.dataset.kod);
    case "prvek": {
      const id = +t.dataset.id, kod = stav.kod;
      zobraz(model.items[id].c);
      vyber(id);
      stav.kod = kod;
      najed([model.items[id]]);
      return panel();
    }
    case "vse": skryte.clear(); viditelnost(); return panel();
    case "jen": serazene().forEach((c) => (c === t.dataset.c ? skryte.delete(c) : skryte.add(c))); vyber(null); viditelnost(); return panel();
    case "jen-lps": serazene().forEach((c) => (HROMOSVOD.has(c) ? skryte.delete(c) : skryte.add(c))); vyber(null); viditelnost(); return panel();
    case "rez-zrus": rez(null); return panel();
    case "mer-znovu": stav.body = []; info(); return kresli();
    case "mer-konec": return mereni(false);
    case "otevri": return $("vyber").click();
    case "ulozeny": return otevriUlozeny(t.dataset.id);
    case "smaz": return sklad.smaz(t.dataset.id).then(uvod);
    case "zpet": $("start").hidden = true; return undefined;
  }
}

function zobraz(c) { if (skryte.delete(c)) viditelnost(); }
function ukazKod(kod, ano) {
  vyber(null);
  if (ano) {
    const ids = model.items.flatMap((x, i) => (x.k === kod ? [i] : []));
    new Set(ids.map((i) => model.items[i].c)).forEach(zobraz);
    stav.kod = kod;
    oznac(ids);
  }
  panel();
}
function mereni(ano) {
  stav.mereni = ano;
  stav.body = [];
  if (ano) { stav.panel = null; stav.prvek = null; zrusOznaceni(); }
  panel();
  info();
  kresli();
}

/* ------------------------------------------------------------ otevírání souborů */
function zprava(html) { const s = $("start"); s.hidden = false; s.innerHTML = html; }

async function uvod(chyba) {
  const sez = await sklad.seznam();
  zprava(`${typeof chyba === "string" ? `<p class="m-chyba" role="alert">${esc(chyba)}</p>` : ""}
    <h2>Modely v tomhle zařízení</h2>
    ${sez.length ? `<ul class="m-ulozene">${sez.map((x) => `<li><button type="button" data-a="ulozeny" data-id="${esc(x.id)}"><b>${esc(x.nazev)}</b><span>otevřeno ${new Date(x.cas).toLocaleString("cs-CZ", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}</span></button><button type="button" class="m-smaz" data-a="smaz" data-id="${esc(x.id)}" aria-label="Odebrat ${esc(x.nazev)} ze zařízení">Odebrat</button></li>`).join("")}</ul>` : `<p>Zatím tu nic není. Model otevřeš v Kanceláři u zakázky přes Procházet složku, nebo přímo ze zařízení.</p>`}
    <div class="m-akce"><button type="button" class="m-hl" data-a="otevri">Otevřít soubor GLB</button>${model ? `<button type="button" data-a="zpet">Zpět na model</button>` : ""}</div>`);
}

function hotovo(data) {
  postav(data);
  $("nazev").textContent = data.name;
  document.title = `${data.name} | 3D model`;
  $("start").hidden = true;
  $("nastroje").hidden = $("pohledy").hidden = false;
  panel();
  info();
  velikost();
}

function preved(buf, name) {
  return new Promise((ok, ne) => {
    const w = new Worker(new URL("./model-worker.js", import.meta.url), { type: "module" });
    w.onmessage = (e) => { w.terminate(); if (e.data.ok) ok(e.data.m); else ne(new Error(e.data.chyba)); };
    w.onerror = () => { w.terminate(); ne(new Error("Model se nepodařilo zpracovat.")); };
    w.postMessage({ buf, name }, [buf]);
  });
}

async function zpracuj(buf, name) {
  zprava(`<p>Připravuju ${esc(name)}…</p><progress></progress>`);
  const data = await preved(buf, name);
  hotovo(data);
  await sklad.uloz(data);
}

async function stahni(url, name) {
  zprava(`<p>Stahuju ${esc(name)}…</p><progress id="prubeh"></progress>`);
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status === 400 || r.status === 403 ? "Odkaz na soubor už vypršel. Otevři model znovu z Kanceláře." : `Soubor se nepodařilo stáhnout (${r.status}).`);
  const celkem = +r.headers.get("content-length") || 0;
  if (!r.body) return r.arrayBuffer();
  const cte = r.body.getReader(), casti = [];
  let n = 0;
  for (;;) {
    const { done, value } = await cte.read();
    if (done) break;
    casti.push(value);
    n += value.length;
    if (celkem) { const p = $("prubeh"); if (p) { p.max = celkem; p.value = Math.min(n, celkem); } }
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of casti) { out.set(c, o); o += c.length; }
  return out.buffer;
}

async function otevriUlozeny(id) {
  try {
    const d = await sklad.nacti(id);
    if (!d) throw new Error("Model už v zařízení není.");
    hotovo(d);
    history.replaceState(null, "", `#m=${encodeURIComponent(id)}`);
  } catch (e) { uvod(e.message); }
}

async function start() {
  try {
    renderer = new WebGLRenderer({ canvas: platno, antialias: true, powerPreference: "high-performance" });
  } catch { return zprava(`<p class="m-chyba" role="alert">Tenhle prohlížeč neumí 3D zobrazení (WebGL).</p>`); }
  renderer.localClippingEnabled = true;
  ovladani = new OrbitControls(kamera, platno);
  Object.assign(ovladani, { enableDamping: true, dampingFactor: 0.14, zoomToCursor: true, minDistance: 0.3, maxDistance: 3000, rotateSpeed: 0.8 });
  ovladani.addEventListener("change", kresli);
  ovladani.addEventListener("start", kresli);
  new ResizeObserver(velikost).observe(platno);
  velikost();

  // klepnutí = krátký dotek bez pohybu a bez druhého prstu
  let dotek = null, prstu = 0;
  platno.addEventListener("pointerdown", (e) => { prstu++; dotek = prstu === 1 && e.button === 0 ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null; });
  const konec = (e) => {
    prstu = Math.max(0, prstu - 1);
    if (e.type === "pointerup" && dotek && e.timeStamp - dotek.t < 600 && Math.hypot(e.clientX - dotek.x, e.clientY - dotek.y) < 9) {
      const b = platno.getBoundingClientRect();
      klepnuti(e.clientX - b.left, e.clientY - b.top);
    }
    dotek = null;
  };
  window.addEventListener("pointerup", (e) => { if (prstu) konec(e); });
  window.addEventListener("pointercancel", (e) => { if (prstu) konec(e); });

  document.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.a) return akce(t);
    if (t.dataset.v) return pohled(t.dataset.v);
    if (t.id === "soubory") return uvod();
    if (t.dataset.p === "mereni") return mereni(!stav.mereni);
    if (t.dataset.p) { if (stav.mereni) mereni(false); stav.panel = stav.panel === t.dataset.p ? null : t.dataset.p; panel(); }
  });
  document.addEventListener("change", (e) => {
    const c = e.target.dataset?.vrstva;
    if (c) { if (e.target.checked) skryte.delete(c); else skryte.add(c); vyber(null); viditelnost(); }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "rez") { rez(+e.target.value); $("rez-v").textContent = m(+e.target.value); }
  });
  $("vyber").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try { await zpracuj(await f.arrayBuffer(), f.name); history.replaceState(null, "", `#m=${encodeURIComponent(f.name)}`); } catch (err) { uvod(err.message); }
  });
  window.addEventListener("hashchange", zAdresy);
  await zAdresy();
}

async function zAdresy() {
  const h = new URLSearchParams(location.hash.slice(1));
  const url = h.get("u"), name = h.get("n") || "model.glb";
  if (url) {
    // stahuje se jen z vlastního úložiště; odkaz z adresy hned zmizí (platí 15 minut) a zůstane jen název
    history.replaceState(null, "", `#m=${encodeURIComponent(name)}`);
    if (!url.startsWith(ZDROJ)) return uvod("Tenhle odkaz nevede do úložiště Kanceláře.");
    try { return await zpracuj(await stahni(url, name), name); } catch (e) { return uvod(e.message); }
  }
  if (h.get("m") && (!model || model.name !== h.get("m"))) return otevriUlozeny(h.get("m"));
  if (!model) return uvod();
}

start();
