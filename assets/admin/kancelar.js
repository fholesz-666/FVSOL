// Kancelář – správa zakázek, faktur a úkolů agenta na PC přímo z administrace (i z mobilu).
// Čtení: přehled, který agent posílá do tabulky agent_snapshot.
// Změny: příkazy do tabulky agent_prikazy – agent je na PC provede stejnou logikou jako svůj panel
// (do pár sekund, když PC běží; jinak hned po zapnutí). Soubory: agent na požádání pošle náhled do
// soukromého úložiště; opravenou verzi z mobilu uloží vedle originálu (nic nepřepisuje).

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const den = (s) => (s ? new Intl.DateTimeFormat("cs-CZ", { day: "numeric", month: "numeric", year: "numeric" }).format(new Date(s)) : "");
const kc = (n) => (n || n === 0 ? `${Math.round(Number(n)).toLocaleString("cs-CZ")} Kč` : "");
const iso = (s) => (s ? String(s).slice(0, 10) : "");
const dnes = () => new Date().toISOString().slice(0, 10);
const pred = (t) => {
  const min = Math.round((Date.now() - new Date(t).getTime()) / 60000);
  if (min < 1) return "právě teď";
  if (min < 60) return `před ${min} min`;
  if (min < 48 * 60) return `před ${Math.round(min / 60)} h`;
  return den(t);
};
const fvsol = (cesta) => "fvsol://" + cesta.split("/").map(encodeURIComponent).join("/");

const STAVY_DEF = {
  rozpracovano: "Rozpracováno", hotovo_ceka: "Hotovo – fakturace později", predano: "Předáno – čeká na fakturu",
  vyfakturovano: "Vyfakturováno", zaplaceno: "Zaplaceno", nefakturuje_se: "Nefakturuje se",
};
const STAV_TRIDA = { rozpracovano: "p-st-prace", hotovo_ceka: "p-st-fakt", predano: "p-st-fakt", vyfakturovano: "p-st-platba", zaplaceno: "p-st-ok", nefakturuje_se: "p-st-ok" };
const TYPY = { fve: "FVE", lps: "LPS", dsps: "DSPS", obecne: "Obecné" };
const FILTRY = [["aktivni", "Rozpracované"], ["fakturovat", "K fakturaci"], ["platba", "Čeká na platbu"], ["hotove", "Hotové"], ["vse", "Vše"]];
const VE_FILTRU = { aktivni: ["rozpracovano"], fakturovat: ["predano", "hotovo_ceka"], platba: ["vyfakturovano"], hotove: ["zaplaceno", "nefakturuje_se"] };
const F_STAV = { pripravena: "V konceptech", odeslana: "Odeslaná", zaplacena: "Zaplacená", stornovana: "Stornovaná" };
const F_TRIDA = { pripravena: "p-st-fakt", odeslana: "p-st-platba", zaplacena: "p-st-ok", stornovana: "p-st-ok" };

export class Kancelar {
  constructor(D, flash) {
    this.D = D;
    this.flash = flash;
    this.el = document.createElement("div");
    this.el.className = "k";
    this.snap = undefined;
    this.ui = { tab: "zakazky", f: "aktivni", q: "", detail: null, novaZ: false, novaF: null, vyf: false, kontrola: null };
    this.cekaji = [];      // příkazy čekající na PC
    this.sleduj = new Map(); // id příkazu → {popis, onDone}
    this.el.addEventListener("click", (e) => this.onClick(e));
    this.el.addEventListener("submit", (e) => this.onSubmit(e));
    this.el.addEventListener("input", (e) => this.onInput(e));
    this.el.addEventListener("change", (e) => this.onChange(e));
    this.el.addEventListener("keydown", (e) => { if (e.key === "Escape") this.zavri(); });
  }

  /* ------------------------------------------------------------ data */
  async load() {
    try {
      const [snap, cek] = await Promise.all([this.D.agentSnapshot(), this.D.cekajici().catch(() => [])]);
      this.snap = snap;
      this.cekaji = cek;
      for (const c of cek) if (!this.sleduj.has(c.id)) this.sleduj.set(c.id, { popis: c.popis });
      if (cek.length) this.hlidej();
    } catch (e) {
      this.flash(e.message || String(e), true);
      if (this.snap === undefined) this.snap = null;
    }
    this.render();
  }
  get d() { return this.snap?.data || {}; }
  get online() { return !!this.snap && (Date.now() - new Date(this.snap.updated_at).getTime()) / 60000 < 25; }
  zak(id) { return (this.d.zakazky || []).find((z) => String(z.id) === String(id)); }
  stavy() { return this.d.stavy || STAVY_DEF; }

  async prikaz(cesta, data, popis, onDone) {
    let r;
    try {
      r = await this.D.prikaz(cesta, data, popis);
    } catch (e) {
      this.flash(e.message || String(e), true);
      return null;
    }
    this.cekaji.push({ id: r.id, cesta, data, popis });
    this.sleduj.set(r.id, { popis, onDone });
    if (cesta !== "/agent/soubor") this.flash(this.online ? `${popis} – odesláno na PC` : `${popis} – PC je vypnuté, provede se po zapnutí`);
    this.render();
    this.hlidej();
    return r.id;
  }

  hlidej() {
    if (this.timer) return;
    const start = Date.now();
    const krok = async () => {
      const ids = [...this.sleduj.keys()];
      if (!ids.length || Date.now() - start > 15 * 60000) { this.timer = null; return; }
      try {
        const rows = await this.D.prikazy(ids);
        const hotove = rows.filter((p) => p.stav !== "ceka");
        for (const p of hotove) {
          const w = this.sleduj.get(p.id);
          this.sleduj.delete(p.id);
          this.cekaji = this.cekaji.filter((x) => x.id !== p.id);
          const v = p.vysledek || {};
          if (p.stav === "chyba") this.flash(`${w?.popis || "Příkaz"}: ${v.chyba || "nepovedlo se"}`, true);
          else if (p.cesta !== "/agent/soubor") this.flash(`${w?.popis || "Hotovo"} ✓${v.info ? " – " + v.info : ""}${v.ulozeno ? " – uloženo jako " + v.ulozeno : ""}${v.cislo ? " – " + v.cislo : ""}`);
          try { await w?.onDone?.(p); } catch { /* */ }
        }
        if (hotove.length) {
          this.render();
          if (hotove.some((p) => p.cesta !== "/agent/soubor")) setTimeout(() => this.load(), 7000);
        }
      } catch { /* zkusí znovu */ }
      this.timer = setTimeout(krok, 2500);
    };
    this.timer = setTimeout(krok, 2000);
  }

  ceka(fn) { return this.cekaji.filter(fn); }
  cekaZak(id) { return this.ceka((p) => String(p.data?.id) === String(id) && p.cesta === "/api/zakazka"); }

  /* ------------------------------------------------------------ vykreslení */
  render() {
    // rozepsané hodnoty ve formulářích (a kurzor) musí přežít překreslení – data se obnovují na pozadí
    const klic = (i) => `${i.form?.dataset.form}:${i.form?.dataset.id || i.form?.dataset.zak || i.form?.dataset.i || ""}:${i.name}`;
    const drz = new Map();
    this.el.querySelectorAll("form[data-form] [name]").forEach((i) => { if (i.dataset.dirty) drz.set(klic(i), i.type === "checkbox" ? i.checked : i.value); });
    const a = document.activeElement;
    const fokus = a && this.el.contains(a) && a.name && a.form ? { k: klic(a), s: a.selectionStart, e: a.selectionEnd } : null;
    const top = this.el.querySelector(".k-modal-body")?.scrollTop;
    this.el.innerHTML = this.snap === undefined ? `<p>Načítám…</p>` : this.view();
    this.el.querySelectorAll("form[data-form] [name]").forEach((i) => {
      const k = klic(i);
      if (drz.has(k)) { if (i.type === "checkbox") i.checked = drz.get(k); else i.value = drz.get(k); i.dataset.dirty = "1"; }
      if (fokus && fokus.k === k) { i.focus(); try { if (fokus.s != null) i.setSelectionRange(fokus.s, fokus.e); } catch { /* */ } }
    });
    const m = this.el.querySelector(".k-modal-body");
    if (m && top) m.scrollTop = top;
  }

  view() {
    const pc = !this.snap ? "Agent zatím nic neposlal" : this.online ? `PC běží · data ${pred(this.snap.updated_at)}` : `PC je vypnuté · data z ${new Date(this.snap.updated_at).toLocaleString("cs-CZ")}`;
    const nc = this.cekaji.filter((p) => p.cesta !== "/agent/soubor").length;
    const cek = nc ? `<span class="k-ceka">⏳ ${nc} ${nc === 1 ? "změna čeká" : nc < 5 ? "změny čekají" : "změn čeká"} na PC</span>` : "";
    const tabs = [["zakazky", "Zakázky"], ["faktury", "Faktury"], ["ukoly", "Úkoly"]]
      .map(([k, l]) => `<button type="button" class="k-tab" data-k="tab" data-v="${k}" aria-pressed="${this.ui.tab === k}">${l}${k === "ukoly" && (this.d.ukoly || []).length ? ` <small>${this.d.ukoly.length}</small>` : ""}</button>`).join("");
    const head = `<div class="p-head"><h1>Kancelář</h1>
      <span class="p-pc ${this.online ? "on" : "off"}"><i></i>${esc(pc)}</span>${cek}
      <span class="k-grow"></span>
      <button class="btn btn-sm" data-k="refresh">Obnovit</button>
      <button class="btn btn-sm btn-dark" data-k="nova-z">+ Nová zakázka</button></div>
      <nav class="k-tabs">${tabs}</nav>`;
    if (!this.snap) {
      return head + `<div class="panel"><p>Sem se ukládá přehled z agenta na tvém PC. Spusť na PC <b>D:\\AI-Assistant\\NASTAV_WEB_ZAKAZKY.bat</b> – agent pak posílá zakázky, faktury a obsah složek a provádí změny, které tady uděláš.</p></div>`;
    }
    const body = this.ui.tab === "faktury" ? this.viewFaktury() : this.ui.tab === "ukoly" ? this.viewUkoly() : this.viewZakazky();
    return head + body + this.viewModal()
      + `<datalist id="k-slozky">${(this.d.slozky || []).map((s) => `<option value="${esc(s)}">`).join("")}</datalist>`
      + `<datalist id="k-klienti">${[...new Set([...(this.d.klienti || []).map((k) => k.nazev), ...(this.d.zakazky || []).map((z) => z.klient)].filter(Boolean))].map((k) => `<option value="${esc(k)}">`).join("")}</datalist>`;
  }

  /* --------------------------- zakázky */
  souhrn() {
    const z = this.d.zakazky || [], p = this.d.prace || {};
    const n = (st) => z.filter((x) => st.includes(x.stav)).length;
    const suma = (a) => (a || []).reduce((s, x) => s + (Number(x.castka) || 0), 0);
    const k = [
      ["aktivni", "Rozpracované", n(VE_FILTRU.aktivni), ""],
      ["fakturovat", "K fakturaci", n(VE_FILTRU.fakturovat), (p.v_mailu || []).length ? `${p.v_mailu.length} v konceptech` : ""],
      ["platba", "Čeká na platbu", (p.cekame || []).length, kc(suma(p.cekame))],
      ["platba", "Po splatnosti", (p.po_splatnosti || []).length, kc(suma(p.po_splatnosti))],
    ];
    return `<div class="p-cards">${k.map(([f, l, c, sub], i) => `<button type="button" class="p-card${i === 3 && c ? " p-warn" : ""}" data-k="filtr" data-v="${f}">
      <span class="p-card-l">${l}</span><span class="p-card-n">${c}</span>${sub ? `<span class="p-card-s">${esc(sub)}</span>` : ""}</button>`).join("")}</div>`;
  }

  chips(z) {
    const o = z.obsah || {};
    if (!z.slozka) return `<span class="p-chip p-chip-0">bez složky</span>${z.navrh_slozky ? `<span class="p-muted">návrh: ${esc(z.navrh_slozky.split(/[\\/]/).pop())}</span>` : ""}`;
    if (!o.existuje) return `<span class="p-chip p-chip-0">složka není na PC</span>`;
    const c = o.pocty || {};
    const ch = (k, l) => (c[k] ? `<span class="p-chip${k === "pdf" ? " p-chip-pdf" : ""}">${l} ${c[k]}</span>` : "");
    return [ch("pdf", "PDF"), ch("dwg", "DWG"), ch("dxf", "DXF"), ch("docx", "DOCX"), ch("xlsx", "XLSX"), ch("foto", "Foto")].join("")
      + (!c.pdf ? `<span class="p-chip p-chip-0">bez PDF</span>` : "")
      + (o.posledni_zmena ? `<span class="p-muted">změna ${esc(den(o.posledni_zmena))}</span>` : "");
  }

  nazev(z) { return z.kod && z.nazev.startsWith(z.kod) ? z.nazev.slice(z.kod.length).replace(/^\s*[·–-]\s*/, "") : z.nazev; }

  viewZakazky() {
    const q = this.ui.q.trim().toLowerCase();
    const list = (this.d.zakazky || [])
      .filter((z) => this.ui.f === "vse" || (VE_FILTRU[this.ui.f] || []).includes(z.stav))
      .filter((z) => !q || [z.kod, z.nazev, z.klient, z.slozka, z.aliasy].join(" ").toLowerCase().includes(q))
      .sort((a, b) => String(b.zmeneno || "").localeCompare(String(a.zmeneno || "")));
    const filtry = FILTRY.map(([k, l]) => `<button type="button" class="p-filter" data-k="filtr" data-v="${k}" aria-pressed="${this.ui.f === k}">${l}</button>`).join("");
    const radky = list.map((z) => {
      const ceka = this.cekaZak(z.id).length;
      const fakt = z.faktura_cislo ? `Faktura ${esc(z.faktura_cislo)}${z.faktura_castka ? " · " + kc(z.faktura_castka) : ""}${z.splatnost ? " · splatnost " + den(z.splatnost) : ""}` : "";
      return `<article class="p-row k-row" data-k="detail" data-v="${z.id}" tabindex="0" role="button" aria-label="Otevřít ${esc(z.nazev)}">
        <div class="p-main">
          <div class="p-title">${z.kod ? `<span class="p-kod">${esc(z.kod)}</span>` : ""}${esc(this.nazev(z))}</div>
          <div class="p-meta">${[z.klient, TYPY[z.oddeleni] && z.oddeleni !== "obecne" ? TYPY[z.oddeleni] : "", z.termin ? "termín " + den(z.termin) : ""].filter(Boolean).map(esc).join(" · ")}</div>
          ${z.poznamka ? `<div class="p-note">${esc(z.poznamka)}</div>` : ""}
          ${fakt ? `<div class="p-meta">${fakt}</div>` : ""}
          <div class="p-obsah">${this.chips(z)}</div>
        </div>
        <div class="p-side">
          <span class="p-st ${STAV_TRIDA[z.stav] || ""}">${esc(this.stavy()[z.stav] || z.stav)}</span>
          ${ceka ? `<span class="k-ceka">⏳ čeká na PC</span>` : ""}
        </div>
      </article>`;
    }).join("");
    return this.souhrn() + `<div class="p-bar"><div class="p-filters">${filtry}</div>
      <input class="input" id="k-q" value="${esc(this.ui.q)}" placeholder="Hledat zakázku, klienta, složku…" aria-label="Hledat"></div>
      <section class="p-list">${radky || `<div class="panel"><p>Žádná zakázka v tomhle výběru.</p></div>`}</section>`;
  }

  /* --------------------------- detail zakázky */
  viewModal() {
    if (this.ui.detail) {
      const z = this.zak(this.ui.detail);
      if (z) return this.modal(esc(this.nazev(z)), this.viewDetail(z));
    }
    if (this.ui.novaZ) return this.modal("Nová zakázka", this.formZakazka(null));
    if (this.ui.novaF) return this.modal("Nová faktura", this.formFaktura(this.ui.novaF));
    return "";
  }

  modal(nadpis, obsah) {
    return `<div class="k-overlay" data-k="zavri-bg"><div class="k-modal" role="dialog" aria-modal="true" aria-label="${nadpis}">
      <div class="k-modal-head"><h2>${nadpis}</h2><button type="button" class="btn btn-sm p-ghost" data-k="zavri" aria-label="Zavřít">✕</button></div>
      <div class="k-modal-body">${obsah}</div></div></div>`;
  }

  viewDetail(z) {
    const st = this.stavy();
    const cek = this.cekaZak(z.id);
    const stavBtns = Object.entries(st).map(([k, l]) => `<button type="button" class="k-stav ${STAV_TRIDA[k] || ""}" data-k="stav" data-v="${k}" aria-pressed="${z.stav === k}">${esc(l.split(" – ")[0])}</button>`).join("");
    const vyf = this.ui.vyf ? `<form class="k-vyf" data-form="vyf">
        <div class="k-grid3">
          <label>Číslo faktury<input class="input" name="faktura_cislo" value="${esc(z.faktura_cislo || "")}"></label>
          <label>Částka Kč<input class="input" name="faktura_castka" inputmode="decimal" value="${esc(z.faktura_castka ?? "")}"></label>
          <label>Splatnost<input class="input" type="date" name="splatnost" value="${esc(iso(z.splatnost))}"></label>
        </div>
        <button class="btn btn-sm btn-dark">Uložit jako vyfakturováno</button>
        <button type="button" class="btn btn-sm p-ghost" data-k="vyf-zrus">Zrušit</button>
        <p class="p-muted">Pro fakturu, kterou jsi vystavil jinde. Novou fakturu přes agenta vystavíš níž v části Faktury.</p></form>` : "";
    const kroky = this.d.kroky || {};
    const krok = Object.keys(kroky).length ? `<label class="k-krok">Krok <select class="select" data-k="krok">${Object.entries(kroky).map(([k, l]) => `<option value="${k}" ${String(z.krok) === k ? "selected" : ""}>${k}. ${esc(l)}</option>`).join("")}</select></label>` : "";
    const slozka = z.slozka
      ? `<div class="k-slozka"><span title="${esc(z.slozka)}">📁 ${esc(z.slozka)}</span>${z.obsah?.existuje ? `<a class="btn btn-xs" href="${esc(fvsol(`slozka/${z.id}`))}">Otevřít na PC</a>` : `<span class="p-chip p-chip-0">na PC neexistuje</span>`}</div>`
      : `<p class="p-muted">Složka není nastavená${z.navrh_slozky ? ` – návrh: <b>${esc(z.navrh_slozky)}</b> <button type="button" class="btn btn-xs" data-k="pouzij-navrh">Použít</button>` : ""}.</p>`;
    return `${cek.length ? `<p class="k-ceka-box">⏳ ${cek.length} ${cek.length === 1 ? "změna čeká" : "změn čeká"} na PC${this.online ? " – provede se do pár sekund" : " – PC je vypnuté, provede se po zapnutí"}.</p>` : ""}
      <section class="k-sec"><h3>Stav</h3><div class="k-stavy">${stavBtns}</div>${vyf}${krok}</section>
      <section class="k-sec"><h3>Složka a soubory</h3>${slozka}${this.viewSoubory(z)}</section>
      <section class="k-sec"><h3>Faktury</h3>${this.fakturyZak(z)}</section>
      <section class="k-sec"><h3>Úkoly</h3>${this.ukolyZak(z)}</section>
      <section class="k-sec"><h3>Údaje</h3>${this.formZakazka(z)}</section>`;
  }

  viewSoubory(z) {
    const o = z.obsah || {};
    if (!z.slozka || !o.existuje) return "";
    const pdf = o.pdf || [];
    const chips = `<div class="p-obsah">${this.chips(z)}</div>`;
    if (!pdf.length) return chips + `<p class="p-muted">Ve složce není žádné PDF.</p>`;
    const kon = this.ui.kontrola;
    return chips + `<ul class="k-files">${pdf.map((f, i) => {
      const k = kon && kon.z === z.id && kon.i === i;
      return `<li>
        <div class="k-file"><span class="k-fn" title="${esc(f.r)}">${esc(f.n)}</span><span class="p-muted">${esc(den(f.m))}${f.r.includes("/") ? " · " + esc(f.r.split("/").slice(0, -1).join("/")) : ""}</span></div>
        <div class="k-fa">
          <button type="button" class="btn btn-xs" data-k="nahled" data-i="${i}">Zobrazit</button>
          <a class="btn btn-xs p-ghost" href="${esc(fvsol(`soubor/${z.id}/${f.r}`))}" title="Otevřít na PC">Na PC</a>
          <button type="button" class="btn btn-xs p-ghost" data-k="kontrola" data-i="${i}">Kontrola</button>
          <label class="btn btn-xs p-ghost k-up">Nahrát opravu<input type="file" accept=".pdf,.dwg,.dxf,.docx,.xlsx,.jpg,.jpeg,.png" data-k="oprava" data-i="${i}" hidden></label>
        </div>
        ${k ? `<form class="k-kon" data-form="kontrola" data-i="${i}">
          <textarea class="input" name="text" rows="2" placeholder="Co je potřeba opravit (nepovinné u OK)"></textarea>
          <button class="btn btn-xs btn-dark" name="vysledek" value="ok">✓ V pořádku</button>
          <button class="btn btn-xs" name="vysledek" value="oprava">✎ K opravě</button>
          <button type="button" class="btn btn-xs p-ghost" data-k="kontrola-zrus">Zrušit</button></form>` : ""}
      </li>`;
    }).join("")}${o.pdf_celkem > pdf.length ? `<li class="p-muted">… a dalších ${o.pdf_celkem - pdf.length} PDF ve složce (otevři složku na PC)</li>` : ""}</ul>
    <p class="p-muted">„Zobrazit“ si PDF stáhne z PC (PC musí běžet). Opravenou verzi (třeba s poznámkami z iPhonu) nahraj přes „Nahrát opravu“ – uloží se vedle originálu jako …_opraveno_datum, originál zůstane.</p>`;
  }

  fakturyZak(z) {
    const f = (this.d.faktury || []).filter((x) => String(x.zakazka_id) === String(z.id));
    return (f.length ? `<ul class="k-list">${f.map((x) => this.fakturaRadek(x)).join("")}</ul>` : `<p class="p-muted">K zakázce zatím není faktura od agenta.</p>`)
      + `<button type="button" class="btn btn-sm" data-k="nova-f" data-v="${z.id}">Vystavit fakturu</button>
         <button type="button" class="btn btn-sm p-ghost" data-k="vyf">Zapsat fakturu vystavenou jinde</button>`;
  }

  ukolyZak(z) {
    const u = (this.d.ukoly || []).filter((x) => String(x.zakazka_id) === String(z.id));
    return `${u.length ? `<ul class="k-list">${u.map((x) => this.ukolRadek(x)).join("")}</ul>` : ""}
      <form class="k-inline" data-form="ukol" data-zak="${z.id}"><input class="input" name="text" placeholder="Nový úkol k zakázce" required>
      <input class="input" type="date" name="termin" aria-label="Termín"><button class="btn btn-sm">Přidat</button></form>`;
  }

  formZakazka(z) {
    const v = (k) => esc(z?.[k] ?? "");
    const typ = z?.oddeleni || "fve";
    return `<form class="k-form" data-form="zakazka" ${z ? `data-id="${z.id}"` : ""}>
      <label class="k-span2">Název *<input class="input" name="nazev" required value="${v("nazev")}"></label>
      <label>Kód<input class="input" name="kod" value="${v("kod")}" placeholder="např. 26JAB001"></label>
      <label>Typ<select class="select" name="typ">${Object.entries(TYPY).map(([k, l]) => `<option value="${k}" ${typ === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="k-span2">Klient<input class="input" name="klient" list="k-klienti" value="${v("klient")}"></label>
      <label>Termín<input class="input" type="date" name="termin" value="${esc(iso(z?.termin))}"></label>
      <label>Další názvy (oddělit ;)<input class="input" name="aliasy" value="${v("aliasy")}"></label>
      <label class="k-span2">Složka na PC<input class="input" name="slozka" list="k-slozky" value="${v("slozka")}" placeholder="Začni psát název složky…"></label>
      <label class="k-span2">Poznámka<textarea class="input" name="poznamka" rows="4">${esc(z?.poznamka_cela ?? z?.poznamka ?? "")}</textarea></label>
      <div class="k-span2"><button class="btn btn-dark">${z ? "Uložit změny" : "Založit zakázku"}</button></div>
    </form>`;
  }

  /* --------------------------- faktury */
  fakturaRadek(x) {
    const po = x.stav === "odeslana" && x.splatnost && x.splatnost < dnes();
    const btn = (st, l) => `<button type="button" class="btn btn-xs p-ghost" data-k="fstav" data-id="${x.id}" data-v="${st}">${l}</button>`;
    const akce = [
      x.pdf ? `<button type="button" class="btn btn-xs" data-k="fnahled" data-id="${x.id}">PDF</button>` : "",
      x.stav === "pripravena" ? btn("odeslana", "Odeslaná") : "",
      x.stav === "odeslana" ? btn("zaplacena", "Zaplacená") + btn("neodeslana", "Vrátit do konceptů") : "",
      x.stav === "zaplacena" ? btn("nezaplacena", "Není zaplacená") : "",
      po ? `<button type="button" class="btn btn-xs p-ghost" data-k="upominka" data-id="${x.id}">Upomínka</button>` : "",
    ].join("");
    const z = x.zakazka_id ? this.zak(x.zakazka_id) : null;
    return `<li class="k-fakt${po ? " p-warn-t" : ""}"><div><b>${esc(x.cislo)}</b> · ${esc(x.odberatel || "")} · <b>${kc(x.castka)}</b>
      <span class="p-muted">${x.vystaveno ? "vystaveno " + den(x.vystaveno) : ""}${x.splatnost ? " · splatnost " + den(x.splatnost) : ""}${z ? " · " + esc(this.nazev(z)) : ""}</span></div>
      <div class="k-fa"><span class="p-st ${F_TRIDA[x.stav] || ""}">${po ? "Po splatnosti" : F_STAV[x.stav] || x.stav}</span>${akce}</div></li>`;
  }

  viewFaktury() {
    const f = (this.d.faktury || []).filter((x) => x.stav !== "stornovana");
    const p = this.d.prace || {};
    const kVyst = (p.k_vystaveni || []);
    return `<div class="k-bar"><button type="button" class="btn btn-sm btn-dark" data-k="nova-f" data-v="">+ Nová faktura</button></div>
      ${kVyst.length ? `<section class="panel"><h2>K vystavení</h2><ul class="k-list">${kVyst.map((x) => {
        const z = (this.d.zakazky || []).find((q) => q.nazev === x.nazev);
        return `<li><b>${esc(x.nazev)}</b>${x.hned ? "" : " <span class='p-muted'>· fakturace později</span>"}
          ${z ? `<button type="button" class="btn btn-xs" data-k="nova-f" data-v="${z.id}">Vystavit</button>` : ""}</li>`;
      }).join("")}</ul></section>` : ""}
      <section class="panel"><h2>Faktury</h2>${f.length ? `<ul class="k-list">${f.map((x) => this.fakturaRadek(x)).join("")}</ul>` : `<p class="p-muted">Agent zatím nemá žádné faktury.</p>`}
      <p class="p-muted">Faktura se vystaví na PC (PDF + koncept e-mailu v poště), nic se samo neodesílá. Upomínku potvrzuješ v Telegramu.</p></section>`;
  }

  formFaktura(n) {
    const z = n.zak ? this.zak(n.zak) : null;
    const kl = (this.d.klienti || []).filter((k) => k.nazev !== "Filip Holesz");
    const hled = (z?.klient || "").toLowerCase();
    const vybrany = z?.klient_id || kl.find((k) => hled && (hled.includes(k.nazev.toLowerCase().split(" ")[0]) || k.nazev.toLowerCase().includes(hled.split(/[ ,]/)[0])))?.id;
    const radky = (n.polozky || [{ nazev: z ? `Projektová dokumentace – ${this.nazev(z)}` : "", cena: z?.faktura_castka || "" }]);
    return `<form class="k-form" data-form="faktura">
      <label class="k-span2">Odběratel<select class="select" name="klient_id"><option value="">– nový podle IČO –</option>${kl.map((k) => `<option value="${k.id}" ${String(vybrany) === String(k.id) ? "selected" : ""}>${esc(k.nazev)}${k.ico ? " · IČO " + esc(k.ico) : ""}</option>`).join("")}</select></label>
      <label>IČO (nový odběratel)<input class="input" name="ico" inputmode="numeric" placeholder="dohledá se v ARES"></label>
      <label>E-mail pro fakturu<input class="input" type="email" name="email" placeholder="nech prázdné = uložený"></label>
      <label class="k-span2">Zakázka<select class="select" name="zakazka_id"><option value="">– bez zakázky –</option>${(this.d.zakazky || []).map((q) => `<option value="${q.id}" ${z && q.id === z.id ? "selected" : ""}>${esc(q.nazev)}</option>`).join("")}</select></label>
      <div class="k-span2 k-pol"><b>Položky</b>${radky.map((p, i) => `<div class="k-pol-r"><input class="input" name="p_nazev_${i}" placeholder="Název položky" value="${esc(p.nazev)}"><input class="input" name="p_cena_${i}" inputmode="decimal" placeholder="Cena Kč" value="${esc(p.cena)}"></div>`).join("")}
        <button type="button" class="btn btn-xs p-ghost" data-k="pol-plus">+ položka</button></div>
      <label>Splatnost (dní)<input class="input" name="splatnost_dni" inputmode="numeric" value="14"></label>
      <label>Poznámka<input class="input" name="poznamka"></label>
      <div class="k-span2"><button class="btn btn-dark">Vystavit fakturu</button> <span class="p-muted">Nejsem plátce DPH – částky jsou konečné.</span></div>
    </form>`;
  }

  /* --------------------------- úkoly */
  ukolRadek(u) {
    const z = u.zakazka_id ? this.zak(u.zakazka_id) : null;
    const po = u.termin && u.termin < dnes();
    const hot = this.ceka((p) => p.cesta === "/api/ukol" && String(p.data?.id) === String(u.id)).length > 0;
    return `<li class="k-ukol"><label><input type="checkbox" data-k="ukol-hotovo" data-id="${u.id}" ${hot ? "checked disabled" : ""}> ${hot ? `<s>${esc(u.text)}</s>` : esc(u.text)}</label>
      <span class="p-muted${po ? " p-warn-t" : ""}">${u.termin ? den(u.termin) : ""}${z && this.ui.tab === "ukoly" ? " · " + esc(this.nazev(z)) : ""}</span></li>`;
  }

  viewUkoly() {
    const u = this.d.ukoly || [];
    return `<section class="panel"><h2>Úkoly</h2>
      <form class="k-inline" data-form="ukol"><input class="input" name="text" placeholder="Nový úkol" required>
        <input class="input" type="date" name="termin" aria-label="Termín">
        <select class="select" name="zakazka_id" aria-label="Zakázka"><option value="">– bez zakázky –</option>${(this.d.zakazky || []).filter((z) => z.stav === "rozpracovano").map((z) => `<option value="${z.id}">${esc(this.nazev(z))}</option>`).join("")}</select>
        <button class="btn btn-sm">Přidat</button></form>
      ${u.length ? `<ul class="k-list">${u.map((x) => this.ukolRadek(x)).join("")}</ul>` : `<p class="p-muted">Žádné otevřené úkoly.</p>`}</section>`;
  }

  /* ------------------------------------------------------------ události */
  zavri() {
    if (!this.ui.detail && !this.ui.novaZ && !this.ui.novaF) return;
    Object.assign(this.ui, { detail: null, novaZ: false, novaF: null, vyf: false, kontrola: null });
    this.render();
  }

  async nahled(data, popis) {
    // okno otevřít hned při kliknutí – jinak ho mobilní prohlížeč po čekání zablokuje
    const w = window.open("", "_blank");
    try { w?.document.write(`<p style="font:16px system-ui;padding:24px">Načítám ${esc(popis)} z PC…</p>`); } catch { /* */ }
    if (!this.online) this.flash("PC je vypnuté – soubor se načte, až se zapne.", true);
    await this.prikaz("/agent/soubor", data, `Náhled: ${popis}`, async (p) => {
      if (p.stav !== "hotovo") { w?.close(); return; }
      try {
        const url = await this.D.agentUrl(p.vysledek.cesta);
        if (w && !w.closed) w.location.href = url;
        else window.location.assign(url);
      } catch (e) { w?.close(); this.flash(e.message, true); }
    });
  }

  async onClick(e) {
    const t = e.target.closest("[data-k]");
    if (!t || t.tagName === "INPUT" || t.tagName === "SELECT") return;
    const k = t.dataset.k, v = t.dataset.v;
    if (k === "zavri-bg" && e.target !== t) return;
    const z = this.ui.detail ? this.zak(this.ui.detail) : null;
    switch (k) {
      case "tab": this.ui.tab = v; return this.render();
      case "filtr": this.ui.tab = "zakazky"; this.ui.f = v; return this.render();
      case "refresh": return this.load();
      case "detail": Object.assign(this.ui, { detail: v, vyf: false, kontrola: null }); return this.render();
      case "nova-z": this.ui.novaZ = true; return this.render();
      case "nova-f": Object.assign(this.ui, { detail: null, novaF: { zak: v || null } }); return this.render();
      case "zavri": case "zavri-bg": return this.zavri();
      case "vyf": this.ui.vyf = true; return this.render();
      case "vyf-zrus": this.ui.vyf = false; return this.render();
      case "stav":
        if (v === "vyfakturovano") { this.ui.vyf = true; return this.render(); }
        if (v === z.stav) return;
        return this.prikaz("/api/zakazka", { id: z.id, stav: v }, `${this.nazev(z)}: ${this.stavy()[v] || v}`);
      case "pouzij-navrh":
        return this.prikaz("/api/zakazka", { id: z.id, slozka: z.navrh_slozky }, `${this.nazev(z)}: složka`);
      case "nahled": {
        const f = z.obsah.pdf[+t.dataset.i];
        return this.nahled({ id: z.id, r: f.r }, f.n);
      }
      case "fnahled": {
        const f = (this.d.faktury || []).find((x) => String(x.id) === t.dataset.id);
        return this.nahled({ faktura: f.id }, `fakturu ${f.cislo}`);
      }
      case "kontrola": this.ui.kontrola = { z: z.id, i: +t.dataset.i }; return this.render();
      case "kontrola-zrus": this.ui.kontrola = null; return this.render();
      case "fstav": {
        const f = (this.d.faktury || []).find((x) => String(x.id) === t.dataset.id);
        const l = { odeslana: "odeslaná", zaplacena: "zaplacená", nezaplacena: "nezaplacená", neodeslana: "vrácena do konceptů" }[v];
        return this.prikaz("/api/faktura/stav", { id: f.id, stav: v }, `Faktura ${f.cislo}: ${l}`);
      }
      case "upominka": {
        const f = (this.d.faktury || []).find((x) => String(x.id) === t.dataset.id);
        return this.prikaz("/api/faktura/upominka", { id: f.id }, `Upomínka ${f.cislo}`);
      }
      case "pol-plus": {
        const form = t.closest("form");
        this.ui.novaF.polozky = this.polozky(form, true);
        this.ui.novaF.polozky.push({ nazev: "", cena: "" });
        return this.render();
      }
    }
  }

  polozky(form, vse = false) {
    const out = [];
    for (let i = 0; form.elements[`p_nazev_${i}`]; i++) {
      const nazev = form.elements[`p_nazev_${i}`].value.trim(), cena = form.elements[`p_cena_${i}`].value.replace(/\s/g, "").replace(",", ".");
      if (vse || (nazev && cena)) out.push({ nazev, cena });
    }
    return out;
  }

  async onSubmit(e) {
    const form = e.target.closest("form[data-form]");
    if (!form) return;
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    form.querySelectorAll("[data-dirty]").forEach((i) => delete i.dataset.dirty);
    const z = this.ui.detail ? this.zak(this.ui.detail) : null;
    switch (form.dataset.form) {
      case "vyf": {
        const castka = fd.faktura_castka.replace(/\s/g, "").replace(",", ".");
        if (castka && isNaN(+castka)) return this.flash("Částka musí být číslo.", true);
        this.ui.vyf = false;
        return this.prikaz("/api/zakazka", { id: z.id, stav: "vyfakturovano", faktura_cislo: fd.faktura_cislo, faktura_castka: castka, splatnost: fd.splatnost }, `${this.nazev(z)}: vyfakturováno`);
      }
      case "zakazka": {
        const data = { nazev: fd.nazev.trim(), kod: fd.kod.trim(), typ: fd.typ, klient: fd.klient.trim(), aliasy: fd.aliasy.trim(), termin: fd.termin, slozka: fd.slozka.trim(), poznamka: fd.poznamka.trim() };
        if (!data.nazev) return this.flash("Vyplň název.", true);
        if (form.dataset.id) {
          data.id = +form.dataset.id;
          return this.prikaz("/api/zakazka", data, `${data.nazev}: údaje`);
        }
        this.ui.novaZ = false;
        return this.prikaz("/api/zakazka", data, `Nová zakázka ${data.nazev}`);
      }
      case "kontrola": {
        const f = z.obsah.pdf[+form.dataset.i];
        const vysledek = e.submitter?.value || "ok";
        if (vysledek === "oprava" && !fd.text.trim()) return this.flash("Napiš, co je potřeba opravit.", true);
        this.ui.kontrola = null;
        return this.prikaz("/agent/kontrola", { id: z.id, r: f.r, vysledek, text: fd.text.trim() }, `Kontrola ${f.n}`);
      }
      case "ukol": {
        const zid = form.dataset.zak || fd.zakazka_id || "";
        return this.prikaz("/api/ukol", { text: fd.text.trim(), termin: fd.termin || "", ...(zid ? { zakazka_id: +zid } : {}) }, `Úkol: ${fd.text.trim().slice(0, 40)}`);
      }
      case "faktura": {
        const polozky = this.polozky(form).map((p) => ({ nazev: p.nazev, cena: +p.cena, mnozstvi: 1, jednotka: "ks" }));
        if (!polozky.length || polozky.some((p) => isNaN(p.cena))) return this.flash("Doplň aspoň jednu položku s cenou.", true);
        if (!fd.klient_id && !fd.ico.trim()) return this.flash("Vyber odběratele nebo zadej IČO.", true);
        const data = { polozky, splatnost_dni: +fd.splatnost_dni || 14, poznamka: fd.poznamka.trim() || undefined, email: fd.email.trim() || undefined };
        if (fd.klient_id) data.klient_id = +fd.klient_id; else data.ico = fd.ico.replace(/\D/g, "");
        if (fd.zakazka_id) data.zakazka_id = +fd.zakazka_id;
        const suma = polozky.reduce((s, p) => s + p.cena, 0);
        if (!confirm(`Vystavit fakturu na ${kc(suma)}? Vytvoří se PDF a koncept e-mailu (nic se neodešle).`)) return;
        this.ui.novaF = null;
        return this.prikaz("/api/faktura/nova", data, `Nová faktura ${kc(suma)}`);
      }
    }
  }

  onInput(e) {
    if (e.target.form?.dataset.form) { e.target.dataset.dirty = "1"; return; }
    if (e.target.id !== "k-q") return;
    this.ui.q = e.target.value;
    const pos = e.target.selectionStart;
    this.render();
    const i = this.el.querySelector("#k-q");
    i.focus();
    i.setSelectionRange(pos, pos);
  }

  async onChange(e) {
    const t = e.target;
    if (t.form?.dataset.form && t.type !== "file") t.dataset.dirty = "1";
    const z = this.ui.detail ? this.zak(this.ui.detail) : null;
    if (t.dataset.k === "krok") return this.prikaz("/api/zakazka", { id: z.id, krok: +t.value }, `${this.nazev(z)}: krok ${t.value}`);
    if (t.dataset.k === "ukol-hotovo") return this.prikaz("/api/ukol", { id: +t.dataset.id, hotovo: true }, "Úkol hotový");
    if (t.dataset.k === "oprava") {
      const file = t.files[0];
      if (!file) return;
      const f = z.obsah.pdf[+t.dataset.i];
      const text = prompt(`Uložit „${file.name}“ jako opravenou verzi souboru ${f.n}?\nMůžeš připsat, co se opravilo (nepovinné):`, "");
      if (text === null) return;
      try {
        this.flash("Nahrávám…");
        const cesta = await this.D.nahrajOpravu(file);
        await this.prikaz("/agent/ulozit", { id: z.id, r: f.r, cesta, text: text.trim() }, `Oprava ${f.n}`);
      } catch (err) { this.flash(err.message || String(err), true); }
    }
  }
}
