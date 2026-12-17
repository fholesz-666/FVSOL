/* FVSOL – rychlý odhad ceny (sekce Cena na úvodní stránce).
   Vzorce FVE, LPS, FVE + LPS a analýzy rizika jsou převzaté z původní kalkulačky Calconic (12/2026),
   elektroinstalace a DSPS jsou odhad – ceny uprav v CENY níže. Výsledek je rozpětí od–do,
   zaokrouhlené na 500 Kč. */
(function () {
  "use strict";
  var root = document.getElementById("cenik");
  if (!root) return;

  // parametry podle typu objektu: příplatek za účel stavby, osoby v budově, podlaží, obvod [m]
  var OBJEKT = {
    rd:      { label: "Rodinný dům",          ucel: 0,     osoby: [0, 0],       podl: [1, 2], obvod: [40, 60] },
    firma:   { label: "Firma, bytový dům",    ucel: 2000,  osoby: [1000, 5000], podl: [1, 3], obvod: [60, 140] },
    verejna: { label: "Veřejná budova",       ucel: 7000,  osoby: [3000, 7000], podl: [2, 4], obvod: [80, 160] },
    skola:   { label: "Škola, školka",        ucel: 10000, osoby: [5000, 7000], podl: [2, 3], obvod: [80, 160] }
  };

  // druhá otázka podle služby
  var VELIKOST = {
    fve:  { q: "Jak velká elektrárna?", opts: [["10", "do 10 kWp", [10, 10]], ["30", "10–30 kWp", [10, 30]], ["50", "30–50 kWp", [30, 50]], ["99", "50–100 kWp", [50, 99]]] },
    lps:  { q: "Jak velká budova?", opts: [["m", "Menší (obvod do 60 m)", [40, 60]], ["s", "Střední (60–120 m)", [60, 120]], ["v", "Velká (nad 120 m)", [120, 200]]] },
    el:   { q: "Jaká plocha?", opts: [["100", "do 100 m²", [8000, 11000]], ["150", "100–150 m²", [11000, 15000]], ["250", "150–250 m²", [15000, 20000]], ["300", "nad 250 m²", [20000, 30000]]] },
    ar:   { q: "Jak velká budova?", opts: [["m", "Menší (obvod do 60 m)", [40, 60]], ["s", "Střední (60–120 m)", [60, 120]], ["v", "Velká (nad 120 m)", [120, 200]]] }
  };
  VELIKOST.fvelps = VELIKOST.fve;
  VELIKOST.dsps = VELIKOST.fve;

  var SLUZBY = [
    ["fve", "FVE", "fve"], ["lps", "Hromosvod", "lps"], ["fvelps", "FVE + hromosvod", "fve"],
    ["el", "Elektroinstalace", "elektro"], ["dsps", "DSPS (skutečné provedení)", "fve"], ["ar", "Analýza rizika", "lps"]
  ];
  var TERMIN = { fve: ["1 týden", "2 týdny", "3 týdny"], lps: ["1 týden", "2 týdny", "3 týdny"], fvelps: ["2 týdny", "3 týdny", "4 týdny"],
                 el: ["2 týdny", "3 týdny", "4 týdny"], dsps: ["1 týden", "1 týden", "2 týdny"], ar: ["3 dny", "1 týden", "1 týden"] };
  var PROHLIDKA = 2000; // osobní prohlídka (+ doprava z Karviné)
  var EL_KOEF = { rd: 1, firma: 1.3, verejna: 1.5, skola: 1.5 };
  var DSPS_KOEF = [0.5, 0.7]; // DSPS = 50–70 % ceny DPS

  var st = { s: "fve", o: "rd", v: "10", p: false };

  function lps(o, ob, i) { return 5000 + o.osoby[i] + ob * 50 + o.ucel + o.podl[i] * 3000; }
  function fve(o, kw, i) { var ob = o.obvod[i]; return 0.2 * (4000 + o.osoby[i] + ob * 50 + o.ucel + o.podl[i] * 3000) + (kw - 10) * 200 + 4800 + (kw > 50 ? 2000 : 1000) + (i ? 2500 : 0); } // horní mez: wallbox + boiler
  function combo(o, kw, i) { var ob = o.obvod[i]; var b = o.osoby[i] + ob * 50 + o.ucel + o.podl[i] * 3000;
    return 0.2 * (6000 + b) + (kw - 10) * 250 + 5000 + (kw > 50 ? 2000 : 1000) + (5000 + b) - 1000; }
  function analyza(o, ob, i) { return 0.2 * (5000 + o.osoby[i] + ob * 50 + o.ucel + o.podl[i] * 3000) + 500; }

  function spocitej() {
    var o = OBJEKT[st.o], vel = VELIKOST[st.s], opt = vel.opts.filter(function (x) { return x[0] === st.v; })[0] || vel.opts[0];
    var r = opt[2], lo, hi;
    if (st.s === "fve") { lo = fve(o, r[0], 0); hi = fve(o, r[1], 1); }
    else if (st.s === "lps") { lo = lps(o, r[0], 0); hi = lps(o, r[1], 1); }
    else if (st.s === "fvelps") { lo = combo(o, r[0], 0); hi = combo(o, r[1], 1); }
    else if (st.s === "ar") { lo = analyza(o, r[0], 0); hi = analyza(o, r[1], 1); }
    else if (st.s === "el") { lo = r[0] * EL_KOEF[st.o]; hi = r[1] * EL_KOEF[st.o]; }
    else { lo = fve(o, r[0], 0) * DSPS_KOEF[0]; hi = fve(o, r[1], 1) * DSPS_KOEF[1]; }
    if (st.p) { lo += PROHLIDKA; hi += PROHLIDKA; }
    lo = Math.round(lo / 500) * 500; hi = Math.max(lo, Math.round(hi / 500) * 500);
    var idx = Math.min(2, (st.o === "rd" ? 0 : 1) + (vel.opts.indexOf(opt) >= 2 ? 1 : 0));
    return { lo: lo, hi: hi, termin: TERMIN[st.s][idx] };
  }

  var kc = function (n) { return n.toLocaleString("cs-CZ").replace(/\u00a0/g, " ") + " Kč"; };

  function chips(name, items, val) {
    return items.map(function (x) {
      return '<button type="button" class="cenik-chip" data-k="' + name + '" data-v="' + x[0] + '" aria-pressed="' + (x[0] === val) + '">' + x[1] + "</button>";
    }).join("");
  }

  function render() {
    var vel = VELIKOST[st.s];
    if (!vel.opts.some(function (x) { return x[0] === st.v; })) st.v = vel.opts[0][0];
    var r = spocitej(), sl = SLUZBY.filter(function (x) { return x[0] === st.s; })[0];
    root.innerHTML =
      '<div class="cenik-q"><p class="cenik-l">Co potřebujete</p><div class="cenik-row">' + chips("s", SLUZBY, st.s) + "</div></div>" +
      '<div class="cenik-q"><p class="cenik-l">Jaký objekt</p><div class="cenik-row">' + chips("o", Object.keys(OBJEKT).map(function (k) { return [k, OBJEKT[k].label]; }), st.o) + "</div></div>" +
      '<div class="cenik-q"><p class="cenik-l">' + vel.q + '</p><div class="cenik-row">' + chips("v", vel.opts, st.v) + "</div></div>" +
      '<label class="cenik-check"><input type="checkbox" data-k="p"' + (st.p ? " checked" : "") + "> Nutná osobní prohlídka na místě (+ doprava z Karviné)</label>" +
      '<div class="cenik-out" aria-live="polite"><span class="cenik-price">' + (r.lo === r.hi ? kc(r.lo) : kc(r.lo) + " – " + kc(r.hi)) + "</span>" +
      '<span class="cenik-note">Orientační odhad · termín zpracování obvykle ' + r.termin + " od kompletních podkladů · nejsem plátce DPH</span></div>" +
      '<p class="cenik-cta"><a class="btn btn-outline-pill btn-custom-light btn-accent" href="zadani/?sluzba=' + sl[2] + '">Pošlete podklady, cenu upřesním</a></p>';
  }

  root.addEventListener("click", function (e) {
    var b = e.target.closest(".cenik-chip");
    if (!b) return;
    st[b.getAttribute("data-k")] = b.getAttribute("data-v");
    render();
  });
  root.addEventListener("change", function (e) {
    if (e.target.getAttribute("data-k") === "p") { st.p = e.target.checked; render(); }
  });
  render();
})();
