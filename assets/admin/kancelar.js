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
const CTENI = new Set(["/agent/soubor", "/agent/slozka"]); // jen čtení – bez hlášek a bez obnovy přehledu
const P_STAV = { nova: "Nová", zajem: "Mám zájem", odeslano: "Odesláno", nezajem: "Nezájem" };
const P_FILTRY = [["otevrene", "Nové a se zájmem"], ["odeslano", "Odesláno"], ["nezajem", "Nezájem"], ["vse", "Vše"]];
const P_TYP = { fve: "FVE", lps: "LPS", dsps: "DSPS", elektro: "Elektro", jine: "Jiné" };
const F_STAV = { pripravena: "V konceptech", odeslana: "Odeslaná", zaplacena: "Zaplacená", stornovana: "Stornovaná" };
const F_TRIDA = { pripravena: "p-st-fakt", odeslana: "p-st-platba", zaplacena: "p-st-ok", stornovana: "p-st-ok" };

export class Kancelar {
  constructor(D, flash) {
    this.D = D;
    this.flash = flash;
    this.el = document.createElement("div");
    this.el.className = "k";
    this.snap = undefined;
    this.ui = { tab: "zakazky", pf: "otevrene", f: "aktivni", q: "", detail: null, novaZ: false, novaF: null, vyf: false, kontrola: null };
    this.cekaji = [];      // příkazy čekající na PC
    this.sleduj = new Map(); // id příkazu → {popis, onDone}
    this.listing = new Map(); // "zakázka:cesta" → obsah složky z PC
    this.vyber = new Set();    // "zakázka|cesta" – soubory do předávacího balíčku
    this.prilez = null;        // příležitosti (tabulka prilezitosti) – null = nenačteno
    this.el.addEventListener("click", (e) => this.onClick(e));
    this.el.addEventListener("submit", (e) => this.onSubmit(e));
    this.el.addEventListener("input", (e) => this.onInput(e));
    this.el.addEventListener("change", (e) => this.onChange(e));
    this.el.addEventListener("keydown", (e) => { if (e.key === "Escape") this.zavri(); });
  }

  /* ------------------------------------------------------------ data */
  async load() {
    try {
      const [snap, cek, pr] = await Promise.all([this.D.agentSnapshot(), this.D.cekajici().catch(() => []),
        this.D.prilezitosti ? this.D.prilezitosti().catch(() => this.prilez || []) : Promise.resolve([])]);
      this.snap = snap;
      this.prilez = pr;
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
  stavy() {
    // pevné pořadí podle průběhu zakázky (JSON z databáze pořadí klíčů nezachová)
    const st = this.d.stavy || {};
    return Object.fromEntries(Object.keys(STAVY_DEF).map((k) => [k, st[k] || STAVY_DEF[k]]));
  }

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
    if (!CTENI.has(cesta)) this.flash(this.online ? `${popis} – odesláno na PC` : `${popis} – PC je vypnuté, provede se po zapnutí`);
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
          else if (!CTENI.has(p.cesta)) this.flash(`${w?.popis || "Hotovo"} ✓${v.info ? " – " + v.info : ""}${v.ulozeno ? " – uloženo jako " + v.ulozeno : ""}${v.cislo ? " – " + v.cislo : ""}`);
          try { await w?.onDone?.(p); } catch { /* */ }
        }
        if (hotove.length) {
          this.render();
          if (hotove.some((p) => !CTENI.has(p.cesta))) setTimeout(() => this.load(), 7000);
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
    const nc = this.cekaji.filter((p) => !CTENI.has(p.cesta)).length;
    const cek = nc ? `<span class="k-ceka">⏳ ${nc} ${nc === 1 ? "změna čeká" : nc < 5 ? "změny čekají" : "změn čeká"} na PC</span>` : "";
    const pocty = { ukoly: (this.d.ukoly || []).length, prilezitosti: (this.prilez || []).filter((p) => p.stav === "nova").length };
    const tabs = [["zakazky", "Zakázky"], ["faktury", "Faktury"], ["ukoly", "Úkoly"], ["prilezitosti", "Příležitosti"]]
      .map(([k, l]) => `<button type="button" class="k-tab" data-k="tab" data-v="${k}" aria-pressed="${this.ui.tab === k}">${l}${pocty[k] ? ` <small>${pocty[k]}</small>` : ""}</button>`).join("");
    const head = `<div class="p-head"><h1>Kancelář</h1>
      <span class="p-pc ${this.online ? "on" : "off"}"><i></i>${esc(pc)}</span>${cek}
      ${this.zalohaInfo()}
      <span class="k-grow"></span>
      <button class="btn btn-sm" data-k="refresh">Obnovit</button>
      <button class="btn btn-sm btn-dark" data-k="nova-z">+ Nová zakázka</button></div>
      <nav class="k-tabs">${tabs}</nav>`;
    if (this.ui.tab === "prilezitosti") return head + this.viewPrilezitosti();
    if (!this.snap) {
      return head + `<div class="panel"><p>Sem se ukládá přehled z agenta na tvém PC. Spusť na PC <b>D:\\AI-Assistant\\NASTAV_WEB_ZAKAZKY.bat</b> – agent pak posílá zakázky, faktury a obsah složek a provádí změny, které tady uděláš.</p></div>`;
    }
    const body = this.ui.tab === "faktury" ? this.viewFaktury() : this.ui.tab === "ukoly" ? this.viewUkoly() : this.viewZakazky();
    return head + body + this.viewModal()
      + `<datalist id="k-slozky">${(this.d.slozky || []).map((s) => `<option value="${esc(s)}">`).join("")}</datalist>`
      + `<datalist id="k-klienti">${[...new Set([...(this.d.klienti || []).map((k) => k.nazev), ...(this.d.zakazky || []).map((z) => z.klient)].filter(Boolean))].map((k) => `<option value="${esc(k)}">`).join("")}</datalist>`;
  }

  zalohaInfo() {
    const z = this.d.zaloha;
    if (!z || !z.cas) return "";
    const stari = (Date.now() - new Date(z.cas).getTime()) / 3600000;
    const ok = z.ok && stari < 36;
    return `<span class="p-pc ${ok ? "on" : "off"}" title="${esc(z.chyba || `zkopírováno ${z.kopirovano || 0} souborů, volno ${z.volno_gb ?? "?"} GB`)}"><i></i>${ok ? `Záloha D: ${esc(pred(z.cas))}` : "⚠ Záloha D: neproběhla"}</span>`;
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
      .filter((z) => !this.ui.firma || z.firma === this.ui.firma)
      .sort((a, b) => String(b.zmeneno || "").localeCompare(String(a.zmeneno || "")));
    const filtry = FILTRY.map(([k, l]) => `<button type="button" class="p-filter" data-k="filtr" data-v="${k}" aria-pressed="${this.ui.f === k}">${l}</button>`).join("");
    const radky = list.map((z) => {
      const ceka = this.cekaZak(z.id).length;
      const fakt = z.faktura_cislo ? `Faktura ${esc(z.faktura_cislo)}${z.faktura_castka ? " · " + kc(z.faktura_castka) : ""}${z.splatnost ? " · splatnost " + den(z.splatnost) : ""}` : "";
      return `<article class="p-row k-row" data-k="detail" data-v="${z.id}" tabindex="0" role="button" aria-label="Otevřít ${esc(z.nazev)}">
        <div class="p-main">
          <div class="p-title">${z.kod ? `<span class="p-kod">${esc(z.kod)}</span>` : ""}${esc(this.nazev(z))}</div>
          <div class="p-meta">${[z.firma && z.firma !== "Přímí klienti" ? z.firma : "", z.klient, TYPY[z.oddeleni] && z.oddeleni !== "obecne" ? TYPY[z.oddeleni] : "", z.termin ? "termín " + den(z.termin) : ""].filter(Boolean).map(esc).join(" · ")}</div>
          ${z.poznamka ? `<div class="p-note">${esc(z.poznamka)}</div>` : ""}
          ${fakt ? `<div class="p-meta">${fakt}</div>` : ""}
          <div class="p-obsah">${this.chips(z)}</div>
        </div>
        <div class="p-side">
          <span class="p-st ${STAV_TRIDA[z.stav] || ""}">${esc(this.stavy()[z.stav] || z.stav)}</span>
          ${ceka ? `<span class="k-ceka">⏳ čeká na PC</span>` : ""}
          ${z.doporuceni ? `<span class="k-novy">Nová – co dál?</span>` : ""}
        </div>
      </article>`;
    }).join("");
    return this.souhrn() + `<div class="p-bar"><div class="p-filters">${filtry}</div>
      <div class="k-search"><select class="select" data-k="firma" aria-label="Firma"><option value="">Všechny firmy</option>${[...new Set((this.d.zakazky || []).map((z) => z.firma).filter(Boolean))].sort((a, b) => a.localeCompare(b, "cs")).map((f) => `<option ${this.ui.firma === f ? "selected" : ""}>${esc(f)}</option>`).join("")}</select>
      <input class="input" id="k-q" value="${esc(this.ui.q)}" placeholder="Hledat zakázku, klienta, složku…" aria-label="Hledat"></div></div>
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
    const krok = Object.keys(kroky).length ? `<label class="k-krok">Krok <select class="select" data-k="krok">${z.krok ? "" : `<option value="" selected>– nenastaveno –</option>`}${Object.entries(kroky).map(([k, l]) => `<option value="${k}" ${String(z.krok) === k ? "selected" : ""}>${k}. ${esc(l)}</option>`).join("")}</select></label>` : "";
    const slozka = z.slozka
      ? `<div class="k-slozka"><span title="${esc(z.slozka)}">📁 ${esc(z.slozka)}</span>${z.obsah?.existuje ? `<a class="btn btn-xs" href="${esc(fvsol(`slozka/${z.id}`))}">Otevřít na PC</a>` : `<span class="p-chip p-chip-0">na PC neexistuje</span>`}</div>`
      : `<p class="p-muted">Složka není nastavená${z.navrh_slozky ? ` – návrh: <b>${esc(z.navrh_slozky)}</b> <button type="button" class="btn btn-xs" data-k="pouzij-navrh">Použít</button>` : ""}.
         <button type="button" class="btn btn-xs" data-k="zaloz-slozku">Založit novou složku</button>
         <span class="p-muted">(Zakázky\\${esc(z.firma || "Přímí klienti")}\\…)</span></p>`;
    return `${cek.length ? `<p class="k-ceka-box">⏳ ${cek.length} ${cek.length === 1 ? "změna čeká" : "změn čeká"} na PC${this.online ? " – provede se do pár sekund" : " – PC je vypnuté, provede se po zapnutí"}.</p>` : ""}
      ${this.viewCoDal(z)}${this.viewPredano(z)}
      <section class="k-sec"><h3>Stav</h3><div class="k-stavy">${stavBtns}</div>${vyf}${krok}</section>
      <section class="k-sec"><h3>Složka a soubory</h3>${slozka}${this.viewSoubory(z)}</section>
      ${this.viewKontrola(z)}
      <section class="k-sec"><h3>Faktury</h3>${this.fakturyZak(z)}</section>
      <section class="k-sec"><h3>Úkoly</h3>${this.ukolyZak(z)}</section>
      <section class="k-sec"><h3>Údaje</h3>${this.formZakazka(z)}${this.viewSloucit(z)}</section>`;
  }

  viewCoDal(z) {
    const d = z.doporuceni;
    if (!d) return "";
    const nab = this.ui.nabidka === z.id;
    return `<section class="k-sec k-codal"><h3>Co dál?</h3>
      <p>${esc(d.text)}</p>
      <div class="k-fa">
        <button type="button" class="btn btn-sm ${d.akce === "nabidka" ? "btn-dark" : ""}" data-k="nabidka">Připravit nabídku</button>
        <button type="button" class="btn btn-sm ${d.akce === "vypracovat" ? "btn-dark" : ""}" data-k="zacit">Začít vypracovávat</button>
        <button type="button" class="btn btn-sm p-ghost" data-k="odmitnout">Nebudu dělat</button>
      </div>
      ${nab ? `<form class="k-form k-nab" data-form="nabidka" data-id="${z.id}">
        <label>Cena Kč<input class="input" name="cena" inputmode="decimal" placeholder="např. 12 500"></label>
        <label>Termín<input class="input" name="termin" placeholder="např. do 3 týdnů od objednávky"></label>
        <label class="k-span2">Komu<input class="input" type="email" name="komu" value="${esc(z.komu || "")}"></label>
        <label class="k-span2">Text (nech prázdné = připravím sám)<textarea class="input" name="text" rows="4"></textarea></label>
        <div class="k-span2"><button class="btn btn-dark">Uložit nabídku do konceptů e-mailu</button>
        <button type="button" class="btn btn-sm p-ghost" data-k="nabidka-zrus">Zrušit</button>
        <p class="p-muted">Nic se neodešle – nabídku zkontroluješ a odešleš z pošty.</p></div></form>` : ""}
    </section>`;
  }

  viewPredano(z) {
    if (!["predano", "hotovo_ceka"].includes(z.stav)) return "";
    const h = z.historie || {};
    const formP = this.ui.pripominky === z.id;
    return `<section class="k-sec k-codal"><h3>Předáno – čeká na klienta</h3>
      <p>${z.predano_dne ? `Předáno ${esc(den(z.predano_dne))}` : "Předáno"}${h.pripominky ? ` · připomínky ${h.pripominky}×` : ""}${h.potvrzeno ? " · <b>klient potvrdil</b>" : ""}.
        Připomínky z mailu agent pozná sám, vrátí zakázku a předá je do Claude. Tady to můžeš udělat ručně.</p>
      <div class="k-fa">
        <button type="button" class="btn btn-sm" data-k="pripominky">🔁 Přišly připomínky</button>
        <button type="button" class="btn btn-sm ${h.potvrzeno ? "btn-dark" : ""}" data-k="nova-f" data-v="${z.id}">🧾 Klient potvrdil – vystavit fakturu</button>
      </div>
      ${formP ? `<form class="k-kon" data-form="pripominky" data-id="${z.id}">
        <textarea class="input" name="text" rows="3" placeholder="Co klient připomínkuje (nepovinné)"></textarea>
        <button class="btn btn-sm btn-dark">Vrátit do rozpracovaných</button>
        <button type="button" class="btn btn-sm p-ghost" data-k="pripominky-zrus">Zrušit</button>
        <p class="p-muted">Předávku připomínek do Claude uděláš v Telegramu u mailu (tlačítko FVE/LPS/DSPS).</p></form>` : ""}
    </section>`;
  }

  viewKontrola(z) {
    const k = z.kontrola;
    if (!k || !k.vykresy && !k.tz_pdf && !(k.chybi || []).length) return "";
    const chybi = k.chybi || [];
    const ok = !k.bez_pdf.length && !k.pdf_starsi.length && k.tz_pdf && !chybi.length;
    const TYP = { fve: "FVE", lps: "LPS", dsps: "DSPS" };
    const li = (t, list) => list.length ? `<li class="k-warn">⚠ ${t}: ${list.length}<ul>${list.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></li>` : "";
    return `<section class="k-sec"><h3>Kontrola před předáním</h3>
      <ul class="k-check">
        <li class="${k.bez_pdf.length ? "" : "k-ok"}">${k.bez_pdf.length ? "" : "✓ "}Výkresy (DWG): ${k.vykresy}${k.bez_pdf.length ? "" : " – všechny mají PDF"}</li>
        ${li("Výkres nemá PDF", k.bez_pdf)}
        ${li("PDF je starší než výkres (možná neaktuální)", k.pdf_starsi)}
        <li class="${k.tz_pdf ? "k-ok" : "k-warn"}">${k.tz_pdf ? "✓ Technická zpráva v PDF je" : "⚠ Nenašel jsem technickou zprávu v PDF"}</li>
        ${k.uplnost_kontrolovano ? (chybi.length
          ? `<li class="k-warn">⚠ Úplnost (${TYP[k.typ] || ""}) – nenašel jsem:<ul>${chybi.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></li>`
          : `<li class="k-ok">✓ Úplnost (${TYP[k.typ] || ""}) – všechny části jsou</li>`) : ""}
        ${k.mimo_standard ? `<li class="p-muted">ℹ ${k.mimo_standard} PDF mimo nové pojmenování (část-číslo_název_Rev.nn), např. ${esc((k.mimo_ukazka || []).slice(0, 2).join(", "))}</li>` : ""}
      </ul>${ok ? `<p class="k-ok">Vypadá to připravené k předání.</p>` : ""}</section>`;
  }

  viewSloucit(z) {
    const jine = (this.d.zakazky || []).filter((x) => x.id !== z.id).sort((a, b) => a.nazev.localeCompare(b.nazev, "cs"));
    return `<details class="k-merge"><summary>Sloučit s jinou zakázkou (duplicita)</summary>
      <form class="k-inline" data-form="sloucit" data-id="${z.id}">
        <select class="select" name="zdroj" required><option value="">– vyber duplicitní zakázku –</option>${jine.map((x) => `<option value="${x.id}">${esc(x.nazev)}${x.klient ? " · " + esc(x.klient.slice(0, 30)) : ""}</option>`).join("")}</select>
        <button class="btn btn-sm">Sloučit do této</button></form>
      <p class="p-muted">Faktury, maily a úkoly vybrané zakázky se přesunou sem, její název zůstane jako další název. Soubory na disku se nemění.</p></details>`;
  }

  souborRadek(z, r, n, m, s) {
    const kon = this.ui.kontrola === r;
    const er = esc(r);
    const ext = (n.split(".").pop() || "").toLowerCase();
    const vyb = this.vyber.has(`${z.id}|${r}`);
    return `<li class="${vyb ? "k-sel" : ""}">
      <div class="k-file"><label class="k-pick" title="Vybrat do předávacího balíčku"><input type="checkbox" data-k="vyber" data-r="${er}" ${vyb ? "checked" : ""}></label><span class="k-fn" title="${er}">${ext === "pdf" ? "📄" : ["dwg", "dxf"].includes(ext) ? "📐" : ["jpg", "jpeg", "png"].includes(ext) ? "🖼" : ext === "glb" ? "🧊" : "📎"} ${esc(n)}</span>
        <span class="p-muted">${[m ? den(m) : "", s ? Math.max(1, Math.round(s / 1024)) + " kB" : "", r.includes("/") && !this.ui.browse ? esc(r.split("/").slice(0, -1).join(" / ")) : ""].filter(Boolean).join(" · ")}</span></div>
      <div class="k-fa">
        <button type="button" class="btn btn-xs" data-k="nahled" data-r="${er}" data-n="${esc(n)}">${["dwg", "dxf"].includes(ext) ? "Stáhnout" : ext === "glb" ? "Otevřít 3D" : "Zobrazit"}</button>
        <a class="btn btn-xs p-ghost" href="${esc(fvsol(`soubor/${z.id}/${r}`))}" title="Otevře soubor na PC">Na PC</a>
        <button type="button" class="btn btn-xs p-ghost" data-k="kontrola" data-r="${er}">Kontrola</button>
        <label class="btn btn-xs p-ghost k-up">Nahrát opravu<input type="file" data-k="oprava" data-r="${er}" data-n="${esc(n)}" hidden></label>
      </div>
      ${kon ? `<form class="k-kon" data-form="kontrola" data-i="${er}">
        <textarea class="input" name="text" rows="2" placeholder="Co je potřeba opravit (u OK nepovinné)"></textarea>
        <button class="btn btn-xs btn-dark" name="vysledek" value="ok">✓ V pořádku</button>
        <button class="btn btn-xs" name="vysledek" value="oprava">✎ K opravě</button>
        <button type="button" class="btn btn-xs p-ghost" data-k="kontrola-zrus">Zrušit</button></form>` : ""}
    </li>`;
  }

  viewVyber(z) {
    const sel = [...this.vyber].filter((k) => k.startsWith(z.id + "|")).map((k) => k.slice(String(z.id).length + 1));
    if (!sel.length) return `<p class="p-muted">Zaškrtni soubory a vytvoříš z nich předávací balíček (ZIP + koncept e-mailu).</p>`;
    return `<form class="k-balicek" data-form="balicek" data-id="${z.id}">
      <b>Vybráno ${sel.length} ${sel.length === 1 ? "soubor" : sel.length < 5 ? "soubory" : "souborů"}</b>
      <span class="p-muted">${sel.map((r) => esc(r.split("/").pop())).join(", ")}</span>
      <label>Komu<input class="input" type="email" name="komu" value="${esc(z.komu || "")}" placeholder="e-mail klienta"></label>
      <label class="k-chk"><input type="checkbox" name="email" checked> připravit i koncept e-mailu s přílohou</label>
      <div><button class="btn btn-sm btn-dark">Vytvořit předávací balíček</button>
      <button type="button" class="btn btn-sm p-ghost" data-k="vyber-zrus">Zrušit výběr</button></div></form>`;
  }

  viewSoubory(z) {
    const o = z.obsah || {};
    if (!z.slozka || !o.existuje) return "";
    const chips = `<div class="p-obsah">${this.chips(z)}</div>`;
    const b = this.ui.browse;
    if (b) {
      const key = `${z.id}:${b.r}`;
      const l = this.listing.get(key);
      const casti = b.r ? b.r.split("/") : [];
      const drob = [`<button type="button" class="k-crumb" data-k="browse" data-r="">${esc(z.slozka.split(/[\\/]/).pop())}</button>`]
        .concat(casti.map((c, i) => `<button type="button" class="k-crumb" data-k="browse" data-r="${esc(casti.slice(0, i + 1).join("/"))}">${esc(c)}</button>`)).join("<span>/</span>");
      let obsah;
      if (!l || l.loading) obsah = `<p class="p-muted">Načítám obsah složky z PC…</p>`;
      else if (l.chyba) obsah = `<p class="p-warn-t">${esc(l.chyba)}</p>`;
      else obsah = `<ul class="k-files">${l.slozky.map((d) => `<li><button type="button" class="k-dir" data-k="browse" data-r="${esc((b.r ? b.r + "/" : "") + d.n)}">📁 ${esc(d.n)}</button></li>`).join("")}
        ${l.soubory.map((f) => this.souborRadek(z, (b.r ? b.r + "/" : "") + f.n, f.n, f.m, f.s)).join("")}
        ${!l.slozky.length && !l.soubory.length ? `<li class="p-muted">Prázdná složka.</li>` : ""}${l.vic ? `<li class="p-muted">Zobrazeno prvních 500 souborů.</li>` : ""}</ul>${this.viewVyber(z)}`;
      return chips + `<div class="k-browse-head"><nav class="k-crumbs" aria-label="Cesta">${drob}</nav>
        <button type="button" class="btn btn-xs p-ghost" data-k="browse-reload">Načíst znovu</button>
        <button type="button" class="btn btn-xs p-ghost" data-k="browse-zavri">Zpět</button></div>${obsah}`;
    }
    const moje = o.moje || [];
    const pdf = moje.length ? moje : (o.pdf || []).slice(0, 8);
    return chips + `<div class="k-browse-head"><b>${moje.length ? `Moje výkresy a zprávy <span class="p-muted">(${o.moje_celkem || moje.length})</span>` : "Poslední PDF"}</b>
        <button type="button" class="btn btn-sm" data-k="browse" data-r="">📂 Ukázat vše</button></div>
      ${pdf.length ? `<ul class="k-files">${pdf.map((f) => this.souborRadek(z, f.r, f.n, f.m, f.s)).join("")}</ul>` : `<p class="p-muted">Ve složce není žádné PDF.</p>`}
      ${this.viewVyber(z)}
      <p class="p-muted">Soubory se otevírají přímo z PC, takže musí běžet. Opravenou verzi (třeba s poznámkami z iPhonu) nahraj přes „Nahrát opravu“: uloží se vedle originálu jako …_opraveno_datum a originál zůstane.</p>`;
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
    const kVyst = (this.d.zakazky || []).filter((z) => ["predano", "hotovo_ceka"].includes(z.stav));
    return `<div class="k-bar"><button type="button" class="btn btn-sm btn-dark" data-k="nova-f" data-v="">+ Nová faktura</button></div>
      ${kVyst.length ? `<section class="panel"><h2>K vystavení</h2><ul class="k-list">${kVyst.map((z) => `<li class="k-fakt"><div><b>${esc(this.nazev(z))}</b>
          <span class="p-muted">${esc(z.klient || "")}${z.stav === "hotovo_ceka" ? " · fakturace později" : ""}</span></div>
          <div class="k-fa"><button type="button" class="btn btn-xs" data-k="nova-f" data-v="${z.id}">Vystavit</button>
          <button type="button" class="btn btn-xs p-ghost" data-k="detail" data-v="${z.id}">Detail</button></div></li>`).join("")}</ul></section>` : ""}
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

  /* --------------------------- příležitosti */
  viewPrilezitosti() {
    const vse = this.prilez || [];
    const f = this.ui.pf;
    const ok = (p) => f === "vse" || (f === "otevrene" ? ["nova", "zajem"].includes(p.stav) : p.stav === f);
    const lhutaOk = (p) => !p.lhuta || new Date(p.lhuta) > new Date() || p.stav === "odeslano";
    const seznam = vse.filter((p) => ok(p) && (f !== "otevrene" || lhutaOk(p)))
      .sort((a, b) => (a.stav === "zajem" ? -1 : 0) - (b.stav === "zajem" ? -1 : 0) || (b.vhodnost || 0) - (a.vhodnost || 0) || String(b.nalezeno).localeCompare(String(a.nalezeno)));
    const chips = P_FILTRY.map(([k, l]) => `<button type="button" class="k-tab" data-k="pfiltr" data-v="${k}" aria-pressed="${f === k}">${l}</button>`).join("");
    const hledat = this.ceka((p) => p.cesta === "/agent/prilezitosti").length ? `<span class="p-muted">⏳ hledání čeká na PC…</span>`
      : `<button class="btn btn-sm" data-k="phledat">Hledat teď</button>`;
    const hlidac = vse.some((p) => p.zdroj === "vz");
    return `<section class="panel"><div class="k-inline"><h2 style="margin:0">Příležitosti</h2><span class="k-grow"></span>${hledat}</div>
      <p class="p-muted">Agent jednou za 3 dny projde veřejné zakázky a poptávky, kde se hledá projektant (projekce, ideálně do 100 kWp, bez realizace), a ke každé napíše, co chtějí a co poslat. Nic sám neodesílá.</p>
      <nav class="k-tabs">${chips}</nav>
      ${this.prilez === null ? `<p>Načítám…</p>` : seznam.length ? seznam.map((p) => this.prilezitostKarta(p)).join("")
        : `<p class="p-muted">${vse.length ? "V tomhle filtru nic není." : "Zatím nic – první hledání proběhne, jakmile na PC poběží agent s klíčem k Hlídači státu."}</p>`}
      ${hlidac ? `<p class="p-muted pr-zdroj">Veřejné zakázky: zdroj <a href="https://www.hlidacstatu.cz/verejnezakazky" target="_blank" rel="noopener">Hlídač státu</a> (CC BY 4.0), shrnutí upravil agent.</p>` : ""}</section>`;
  }

  prilezitostKarta(p) {
    const l = p.lhuta ? new Date(p.lhuta) : null;
    const dni = l ? Math.ceil((l - Date.now()) / 86400000) : null;
    const lhuta = l ? `<span class="p-chip${dni <= 5 ? " p-chip-0" : ""}">lhůta ${den(p.lhuta)}${dni >= 0 ? ` (${dni} d)` : " – prošla"}</span>` : "";
    const li = (a) => (a || []).map((x) => `<li>${esc(x)}</li>`).join("");
    const docs = (p.dokumenty || []).filter((d) => d && /^https?:/i.test(d.url || "")).slice(0, 8)
      .map((d) => `<a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.nazev || "dokument")}</a>`).join(" · ");
    const url = /^https?:/i.test(p.url || "") ? p.url : p.zdroj_url;
    const akce = Object.entries(P_STAV).filter(([k]) => k !== p.stav && k !== "nova")
      .map(([k, n]) => `<button class="btn btn-sm${k === "zajem" ? " btn-dark" : ""}" data-k="pstav" data-id="${esc(p.id)}" data-v="${k}">${n}</button>`).join("");
    return `<article class="pr-karta pr-${esc(p.stav)}">
      <div class="pr-hlava"><b>${esc(p.nazev)}</b>
        <span class="p-chip">${p.zdroj === "vz" ? "Veřejná zakázka" : "Poptávka / inzerát"}</span>${p.typ && P_TYP[p.typ] ? `<span class="p-chip">${P_TYP[p.typ]}</span>` : ""}
        ${p.vhodnost ? `<span class="pr-vhodnost" title="Jak sedí (podle agenta)">${"●".repeat(Math.min(5, p.vhodnost))}${"○".repeat(Math.max(0, 5 - p.vhodnost))}</span>` : ""}
        ${p.stav !== "nova" ? `<span class="p-chip p-chip-pdf">${P_STAV[p.stav]}</span>` : ""}</div>
      <div class="p-muted">${[p.zadavatel, p.misto, p.hodnota ? kc(p.hodnota) + " bez DPH" : ""].filter(Boolean).map(esc).join(" · ")} ${lhuta}</div>
      ${p.shrnuti ? `<p>${esc(p.shrnuti)}</p>` : ""}
      <div class="pr-sloupce">
        ${(p.pozadavky || []).length ? `<div><h4>Co chtějí</h4><ul>${li(p.pozadavky)}</ul></div>` : ""}
        ${(p.co_poslat || []).length || p.kam ? `<div><h4>Co poslat</h4><ul>${li(p.co_poslat)}</ul>${p.kam ? `<p><b>Kam:</b> ${esc(p.kam)}</p>` : ""}</div>` : ""}
      </div>
      ${docs ? `<p class="pr-docs"><b>Podklady:</b> ${docs}</p>` : ""}
      <div class="k-inline">${url ? `<a class="btn btn-sm" href="${esc(url)}" target="_blank" rel="noopener">Otevřít zakázku ↗</a>` : ""}
        ${p.zdroj_url && p.zdroj_url !== url ? `<a class="btn btn-sm" href="${esc(p.zdroj_url)}" target="_blank" rel="noopener">Hlídač státu ↗</a>` : ""}
        <span class="k-grow"></span>${akce}</div>
    </article>`;
  }

  async prilezitostStav(id, stav) {
    try {
      const r = await this.D.prilezitostStav(id, { stav });
      const p = (this.prilez || []).find((x) => x.id === id);
      if (p) p.stav = r.stav;
      this.flash(`Označeno: ${P_STAV[stav]}`);
    } catch (e) { this.flash(e.message || String(e), true); }
    this.render();
  }

  /* ------------------------------------------------------------ události */
  zavri() {
    if (!this.ui.detail && !this.ui.novaZ && !this.ui.novaF) return;
    Object.assign(this.ui, { detail: null, novaZ: false, novaF: null, vyf: false, kontrola: null, browse: null, nabidka: null, pripominky: null });
    this.render();
  }

  async prochazej(z, r) {
    this.ui.browse = { r };
    this.ui.kontrola = null;
    const key = `${z.id}:${r}`;
    if (this.listing.get(key) && !this.listing.get(key).chyba) return this.render();
    if (!this.online) { this.listing.set(key, { chyba: "PC je vypnuté – složku teď nejde procházet. Poslední PDF z přehledu vidíš po kliknutí na Zpět." }); return this.render(); }
    this.listing.set(key, { loading: true });
    this.render();
    await this.prikaz("/agent/slozka", { id: z.id, r }, `Složka ${r || z.slozka}`, (p) => {
      this.listing.set(key, p.stav === "hotovo" ? p.vysledek : { chyba: p.vysledek?.chyba || "Nepovedlo se načíst složku." });
      this.render();
    });
  }

  async nahled(data, popis) {
    if (!this.online) return this.flash("PC je vypnuté – soubor teď nejde otevřít. Zkus to, až poběží.", true);
    // okno otevřít hned při kliknutí – jinak ho mobilní prohlížeč po čekání zablokuje
    const w = window.open("", "_blank");
    try { w?.document.write(`<p style="font:16px system-ui;padding:24px">Načítám ${esc(popis)} z PC…</p>`); } catch { /* */ }
    await this.prikaz("/agent/soubor", data, `Náhled: ${popis}`, async (p) => {
      if (p.stav !== "hotovo") { w?.close(); return; }
      try {
        let url = await this.D.agentUrl(p.vysledek.cesta);
        // model GLB prohlížeč sám neukáže – otevře se ve vlastním 3D prohlížeči
        if (/\.glb$/i.test(data.r || "")) url = new URL(`model.html#${new URLSearchParams({ u: url, n: popis })}`, location.href).href;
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
      case "pfiltr": this.ui.pf = v; return this.render();
      case "pstav": return this.prilezitostStav(t.dataset.id, v);
      case "phledat": return this.prikaz("/agent/prilezitosti", {}, "Hledat příležitosti");
      case "filtr": this.ui.tab = "zakazky"; this.ui.f = v; return this.render();
      case "refresh": return this.load();
      case "detail": Object.assign(this.ui, { detail: v, vyf: false, kontrola: null, browse: null }); return this.render();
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
      case "nahled": return this.nahled({ id: z.id, r: t.dataset.r }, t.dataset.n);
      case "browse": return this.prochazej(z, t.dataset.r || "");
      case "browse-reload": this.listing.delete(`${z.id}:${this.ui.browse.r}`); return this.prochazej(z, this.ui.browse.r);
      case "browse-zavri": this.ui.browse = null; this.ui.kontrola = null; return this.render();
      case "fnahled": {
        const f = (this.d.faktury || []).find((x) => String(x.id) === t.dataset.id);
        return this.nahled({ faktura: f.id }, `fakturu ${f.cislo}`);
      }
      case "kontrola": this.ui.kontrola = t.dataset.r; return this.render();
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
      case "pripominky": this.ui.pripominky = z.id; return this.render();
      case "pripominky-zrus": this.ui.pripominky = null; return this.render();
      case "nabidka": this.ui.nabidka = z.id; return this.render();
      case "nabidka-zrus": this.ui.nabidka = null; return this.render();
      case "zacit": return this.prikaz("/api/zakazka", { id: z.id, krok: 2 }, `${this.nazev(z)}: začínám vypracovávat`);
      case "odmitnout":
        if (!confirm("Označit zakázku jako „Nefakturuje se“ (nebudu dělat)?")) return;
        return this.prikaz("/api/zakazka", { id: z.id, stav: "nefakturuje_se" }, `${this.nazev(z)}: nebudu dělat`);
      case "zaloz-slozku": return this.prikaz("/agent/zaloz_slozku", { id: z.id }, `${this.nazev(z)}: nová složka`);
      case "vyber-zrus": [...this.vyber].filter((x) => x.startsWith(z.id + "|")).forEach((x) => this.vyber.delete(x)); return this.render();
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
        const r = form.dataset.i, n = r.split("/").pop();
        const vysledek = e.submitter?.value || "ok";
        if (vysledek === "oprava" && !fd.text.trim()) return this.flash("Napiš, co je potřeba opravit.", true);
        this.ui.kontrola = null;
        return this.prikaz("/agent/kontrola", { id: z.id, r, vysledek, text: fd.text.trim() }, `Kontrola ${n}`);
      }
      case "nabidka": {
        this.ui.nabidka = null;
        return this.prikaz("/agent/nabidka", { id: z.id, cena: fd.cena.trim(), termin: fd.termin.trim(), komu: fd.komu.trim(), text: fd.text.trim() }, `Nabídka ${this.nazev(z)}`);
      }
      case "pripominky": {
        this.ui.pripominky = null;
        return this.prikaz("/agent/pripominky", { id: z.id, text: fd.text.trim() }, `${this.nazev(z)}: připomínky`);
      }
      case "balicek": {
        const soubory = [...this.vyber].filter((k) => k.startsWith(z.id + "|")).map((k) => k.slice(String(z.id).length + 1));
        if (!this.online) return this.flash("PC je vypnuté – balíček teď nejde vytvořit.", true);
        soubory.forEach((r) => this.vyber.delete(`${z.id}|${r}`));
        return this.prikaz("/agent/balicek", { id: z.id, soubory, komu: fd.komu.trim(), email: !!fd.email }, `Předávací balíček ${this.nazev(z)}`);
      }
      case "sloucit": {
        const zdroj = this.zak(fd.zdroj);
        if (!zdroj) return;
        if (!confirm(`Sloučit „${zdroj.nazev}“ do „${z.nazev}“?\nFaktury, maily a úkoly se přesunou sem a „${zdroj.nazev}“ zmizí z přehledu.`)) return;
        return this.prikaz("/agent/sloucit", { cil: z.id, zdroje: [zdroj.id] }, `Sloučení do ${this.nazev(z)}`);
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
    if (t.dataset.k === "krok" && t.value) return this.prikaz("/api/zakazka", { id: z.id, krok: +t.value }, `${this.nazev(z)}: krok ${t.value}`);
    if (t.dataset.k === "vyber") {
      const k = `${z.id}|${t.dataset.r}`;
      if (t.checked) this.vyber.add(k); else this.vyber.delete(k);
      return this.render();
    }
    if (t.dataset.k === "firma") { this.ui.firma = t.value; return this.render(); }
    if (t.dataset.k === "ukol-hotovo") return this.prikaz("/api/ukol", { id: +t.dataset.id, hotovo: true }, "Úkol hotový");
    if (t.dataset.k === "oprava") {
      const file = t.files[0];
      if (!file) return;
      const r = t.dataset.r, n = t.dataset.n;
      const text = prompt(`Uložit „${file.name}“ jako opravenou verzi souboru ${n}?\nOriginál zůstane, oprava se uloží vedle něj.\nMůžeš připsat, co se opravilo (nepovinné):`, "");
      t.value = "";
      if (text === null) return;
      try {
        this.flash("Nahrávám…");
        const cesta = await this.D.nahrajOpravu(file);
        await this.prikaz("/agent/ulozit", { id: z.id, r, cesta, text: text.trim() }, `Oprava ${n}`, () => this.listing.delete(`${z.id}:${r.split("/").slice(0, -1).join("/")}`));
      } catch (err) { this.flash(err.message || String(err), true); }
    }
  }
}
