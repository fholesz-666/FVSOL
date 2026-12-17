// Záložka Přehled – data posílá agent z PC (tabulka agent_snapshot): zakázky, obsah složek, fakturace.
// Odkazy fvsol:// otevřou složku nebo PDF přímo na PC, kde běží agent (obsluhuje je tools/otevri.py).

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const den = (s) => (s ? new Intl.DateTimeFormat("cs-CZ", { day: "numeric", month: "numeric", year: "numeric" }).format(new Date(s)) : "");
const kc = (n) => (n || n === 0 ? `${Math.round(Number(n)).toLocaleString("cs-CZ")} Kč` : "");
const pred = (iso) => {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "právě teď";
  if (min < 60) return `před ${min} min`;
  if (min < 48 * 60) return `před ${Math.round(min / 60)} h`;
  return `${den(iso)}`;
};
const odkaz = (cesta) => "fvsol://" + cesta.split("/").map(encodeURIComponent).join("/");

export const FILTRY = [
  ["aktivni", "Rozpracované"],
  ["fakturovat", "K fakturaci"],
  ["platba", "Čeká na platbu"],
  ["hotove", "Hotové"],
  ["vse", "Vše"],
];
const VE_FILTRU = {
  aktivni: ["rozpracovano"],
  fakturovat: ["predano", "hotovo_ceka"],
  platba: ["vyfakturovano"],
  hotove: ["zaplaceno", "nefakturuje_se"],
};
const STAV_TRIDA = { rozpracovano: "p-st-prace", hotovo_ceka: "p-st-fakt", predano: "p-st-fakt", vyfakturovano: "p-st-platba", zaplaceno: "p-st-ok", nefakturuje_se: "p-st-ok" };
const ODDELENI = { fve: "FVE", lps: "LPS", dsps: "DSPS", obecne: "" };

export function stavPC(snap) {
  if (!snap) return { online: false, text: "Agent zatím nic neposlal" };
  const min = (Date.now() - new Date(snap.updated_at).getTime()) / 60000;
  return { online: min < 25, text: min < 25 ? `PC běží · aktualizováno ${pred(snap.updated_at)}` : `PC je vypnuté nebo agent neběží · data z ${new Date(snap.updated_at).toLocaleString("cs-CZ")}` };
}

function souhrnKarty(d) {
  const z = d.zakazky || [], p = d.prace || {};
  const pocet = (st) => z.filter((x) => st.includes(x.stav)).length;
  const suma = (arr) => (arr || []).reduce((s, x) => s + (Number(x.castka) || 0), 0);
  const po = p.po_splatnosti || [], cek = p.cekame || [];
  const k = [
    ["aktivni", "Rozpracované", pocet(VE_FILTRU.aktivni), ""],
    ["fakturovat", "K fakturaci", pocet(VE_FILTRU.fakturovat), (p.v_mailu || []).length ? `${p.v_mailu.length} v konceptech` : ""],
    ["platba", "Čeká na platbu", cek.length, kc(suma(cek))],
    ["platba", "Po splatnosti", po.length, kc(suma(po))],
  ];
  return `<div class="p-cards">${k.map(([f, l, n, sub], i) => `<button type="button" class="p-card${i === 3 && n ? " p-warn" : ""}" data-pf="${f}">
    <span class="p-card-l">${l}</span><span class="p-card-n">${n}</span>${sub ? `<span class="p-card-s">${esc(sub)}</span>` : ""}</button>`).join("")}</div>`;
}

function obsahHtml(z, otevreno) {
  const o = z.obsah || {};
  if (!z.slozka) return `<span class="p-muted">Složka není nastavená</span>`;
  if (!o.existuje) return `<span class="p-muted">Složka na PC neexistuje</span>`;
  const c = o.pocty || {};
  const chip = (k, l) => (c[k] ? `<span class="p-chip${k === "pdf" ? " p-chip-pdf" : ""}">${l} ${c[k]}</span>` : "");
  const chips = [chip("pdf", "PDF"), chip("dwg", "DWG"), chip("dxf", "DXF"), chip("docx", "DOCX"), chip("xlsx", "XLSX"), chip("foto", "Foto")].join("")
    || `<span class="p-chip p-chip-0">prázdná</span>`;
  const bezPdf = !c.pdf ? `<span class="p-chip p-chip-0">bez PDF</span>` : "";
  const seznam = otevreno && (o.pdf || []).length
    ? `<ul class="p-files">${o.pdf.map((f) => `<li><a href="${esc(odkaz(`soubor/${z.id}/${f.r}`))}" title="${esc(f.r)}">${esc(f.n)}</a><span>${esc(den(f.m))}</span></li>`).join("")}
       ${o.pdf_celkem > o.pdf.length ? `<li class="p-muted">… a dalších ${o.pdf_celkem - o.pdf.length} PDF ve složce</li>` : ""}</ul>` : "";
  return `<div class="p-obsah">${chips}${bezPdf}${o.posledni_zmena ? `<span class="p-muted">změna ${esc(den(o.posledni_zmena))}</span>` : ""}</div>${seznam}`;
}

function radek(z, ui) {
  const otevreno = !!ui.open[z.id];
  const npdf = z.obsah?.pocty?.pdf || 0;
  const fakt = z.faktura_cislo ? `Faktura ${esc(z.faktura_cislo)}${z.faktura_castka ? " · " + kc(z.faktura_castka) : ""}${z.splatnost ? " · splatnost " + den(z.splatnost) : ""}` : "";
  return `<article class="p-row">
    <div class="p-main">
      <div class="p-title">${z.kod ? `<span class="p-kod">${esc(z.kod)}</span>` : ""}${esc(z.kod && z.nazev.startsWith(z.kod) ? z.nazev.slice(z.kod.length).replace(/^\s*·\s*/, "") : z.nazev)}</div>
      <div class="p-meta">${[z.klient, z.oddeleni in ODDELENI ? ODDELENI[z.oddeleni] : z.oddeleni].filter(Boolean).map(esc).join(" · ")}${z.zmeneno ? ` · upraveno ${esc(den(z.zmeneno))}` : ""}</div>
      ${z.poznamka ? `<div class="p-note">${esc(z.poznamka)}</div>` : ""}
      ${fakt ? `<div class="p-meta">${fakt}</div>` : ""}
      ${obsahHtml(z, otevreno)}
    </div>
    <div class="p-side">
      <span class="p-st ${STAV_TRIDA[z.stav] || ""}">${esc(z.stav_nazev || z.stav)}</span>
      ${z.slozka && z.obsah?.existuje ? `<a class="btn btn-xs" href="${esc(odkaz(`slozka/${z.id}`))}" title="${esc(z.slozka)}">Otevřít složku</a>` : ""}
      ${npdf ? `<button type="button" class="btn btn-xs p-ghost" data-pt="${z.id}">${otevreno ? "Skrýt PDF" : `PDF (${npdf})`}</button>` : ""}
    </div>
  </article>`;
}

function fakturace(d) {
  const p = d.prace || {};
  const blok = (nadpis, arr, fmt) => (arr && arr.length ? `<div class="p-fblok"><h3>${nadpis}</h3><ul>${arr.map(fmt).join("")}</ul></div>` : "");
  const html = [
    blok("Po splatnosti", p.po_splatnosti, (x) => `<li class="p-warn-t"><b>${esc(x.nazev)}</b> ${kc(x.castka)} · ${x.dni} dní po splatnosti${x.cislo ? ` · ${esc(x.cislo)}` : ""}</li>`),
    blok("Připravené v konceptech (odeslat)", p.v_mailu, (x) => `<li><b>${esc(x.nazev)}</b> ${kc(x.castka)}${x.cislo ? ` · ${esc(x.cislo)}` : ""}</li>`),
    blok("Čekáme na platbu", p.cekame, (x) => `<li><b>${esc(x.nazev)}</b> ${kc(x.castka)}${x.splatnost ? ` · splatnost ${den(x.splatnost)}` : ""}</li>`),
    blok("K vystavení", p.k_vystaveni, (x) => `<li><b>${esc(x.nazev)}</b>${x.hned ? "" : " · fakturace později"}</li>`),
  ].join("");
  return html ? `<section class="panel"><h2>Fakturace</h2><div class="p-fakt">${html}</div></section>` : "";
}

export function viewPrehled(snap, ui) {
  const pc = stavPC(snap);
  const head = `<div class="p-head"><h1>Přehled</h1>
    <span class="p-pc ${pc.online ? "on" : "off"}"><i></i>${esc(pc.text)}</span>
    <button class="btn btn-sm" data-act="prehled-refresh">Obnovit</button></div>`;
  if (!snap) {
    return head + `<div class="panel"><p>Sem se ukládá přehled z agenta na tvém PC. Spusť na PC <b>D:\\AI-Assistant\\NASTAV_WEB_ZAKAZKY.bat</b> – po restartu agent pošle zakázky, fakturaci a obsah složek a pak je posílá každých 10 minut.</p></div>`;
  }
  const d = snap.data || {};
  const q = (ui.q || "").trim().toLowerCase();
  const vybrane = (d.zakazky || [])
    .filter((z) => ui.f === "vse" || (VE_FILTRU[ui.f] || []).includes(z.stav))
    .filter((z) => !q || [z.kod, z.nazev, z.klient, z.slozka].join(" ").toLowerCase().includes(q))
    .sort((a, b) => String(b.zmeneno || "").localeCompare(String(a.zmeneno || "")));
  const chips = FILTRY.map(([k, l]) => `<button type="button" class="p-filter" data-pf="${k}" aria-pressed="${ui.f === k}">${l}</button>`).join("");
  return head + souhrnKarty(d) + `
    <div class="p-bar"><div class="p-filters">${chips}</div>
      <input class="input" id="p-q" value="${esc(ui.q)}" placeholder="Hledat zakázku, klienta…" aria-label="Hledat"></div>
    <section class="p-list">${vybrane.length ? vybrane.map((z) => radek(z, ui)).join("") : `<div class="panel"><p>Žádná zakázka v tomhle výběru.</p></div>`}</section>
    ${fakturace(d)}
    <p class="p-muted p-help">Tlačítka „Otevřít složku“ a názvy PDF fungují na PC, kde běží agent. Jinde vidíš jen přehled.</p>`;
}
