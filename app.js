'use strict';

/* ---------- Daten ---------- */

const KEY = 'taxicoach.v1';

const DEFAULTS = {
  settings: {
    goal: 200,            // Tagesziel Umsatz in Euro
    aiModel: 'opus',      // 'opus' = beste Qualität, 'haiku' = sparsam
    voice: false,         // Sprachansage: wichtige Hinweise laut vorlesen
    places: ['Hauptbahnhof', 'Bf Messe/Deutz', 'Flughafen', 'Altstadt/Heumarkt', 'Ringe', 'Zülpicher Str.',
      'Ehrenfeld', 'Südstadt', 'Lanxess Arena', 'Koelnmesse', 'Uniklinik', 'Stadion', 'Hotel']
  },
  shifts: [],   // { id, start, end }
  rides: [],    // { id, shiftId, t, amount, tip, pay, place, src }
  costs: [],    // { id, t, amount, kind }
  waits: [],    // { id, t, place, min } – am Halteplatz gewartet und ohne Fahrgast weggefahren
  uber: [],     // { id, t, route, price } – selbst nachgesehene und notierte Uber-Preise
  stand: null,  // { name, since } – hier stehe ich gerade
  trip: null,   // { place, wait, start } – laufende Fahrt ab einem Halteplatz
  check: { day: '', done: {} },
  backupAt: 0,  // Zeitpunkt der letzten Sicherung (für die wöchentliche Erinnerung)
  last: { pay: 'Bar', src: 'Halteplatz' }
};

const OLD_PLACES = ['Hauptbahnhof', 'Flughafen', 'Innenstadt', 'Krankenhaus', 'Hotel', 'Kneipenviertel'];

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return merge(JSON.parse(raw));
  } catch (e) { /* kaputte oder gesperrte Daten: mit leerem Stand starten */ }
  return JSON.parse(JSON.stringify(DEFAULTS));
}

function merge(d) {
  const base = JSON.parse(JSON.stringify(DEFAULTS));
  const s = Object.assign(base, d);
  const ds = d.settings || {};
  s.settings = Object.assign({}, DEFAULTS.settings, ds);
  // Beispielorte aus der ersten Version durch die Kölner Orte ersetzen; eigene Eingaben bleiben
  if (Array.isArray(ds.places) && ds.places.join('|') === OLD_PLACES.join('|')) s.settings.places = DEFAULTS.settings.places.slice();
  // Tarif und Umsatzanteil sind nicht mehr einstellbar (der Rechner nutzt immer den Kölner Tarif)
  ['tariff', 'tariffMode', 'tariffIsExample', 'share'].forEach(k => delete s.settings[k]);
  ['shifts', 'rides', 'costs', 'waits', 'uber'].forEach(k => { if (!Array.isArray(s[k])) s[k] = []; });
  if (!s.check || typeof s.check !== 'object') s.check = { day: '', done: {} };
  s.last = Object.assign({}, DEFAULTS.last, d.last || {});
  return s;
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('Speichern nicht möglich – Speicher voll oder gesperrt'); }
}

let S = load();
let tab = 'heute';

// Halteplätze aus halteplaetze.js: [Kanal, Nr., Name, Zone, Lage, Plätze, Rufsäule, Zeiten, Hinweis]
// Kanal 5 = Sonderplätze aus der Liste der Stadt (Hauptbahnhof, Flughafen, Messe, Veranstaltungsorte).
// Kartenpositionen (aus OpenStreetMap ermittelt) stehen als zweite Liste in derselben Datei.
const GEO = window.HALTEPLAETZE_GEO || [];
// Umfeld je Platz (aus OpenStreetMap gezählt): [[Anzahl je Art in der Reihenfolge von UMFELD_ARTEN], [auffällige Namen]]
const UMFELD = window.HALTEPLAETZE_UMFELD || [];
const UMFELD_ARTEN = ['bahnhof', 'hotel', 'klinik', 'bahnbetrieb', 'event', 'nacht', 'restaurant', 'buero',
  'versicherung', 'industrie', 'pflege', 'arzt', 'einkauf', 'uni'];
const HP = (window.HALTEPLAETZE || []).map((a, i) => ({
  ch: a[0], nr: a[1], name: a[2], zone: a[3], lage: a[4], n: a[5], rs: !!a[6], hrs: a[7] || '', note: a[8] || '', pos: GEO[i] || null,
  env: UMFELD[i] ? Object.fromEntries(UMFELD_ARTEN.map((k, j) => [k, UMFELD[i][0][j] || 0])) : null,
  envNames: UMFELD[i] ? UMFELD[i][1] || [] : []
}));
let hpNear = false;
const CHANNELS = { 1: 'Süd und West', 2: 'Nord und Ehrenfeld', 3: 'Rechtsrheinisch', 4: 'Innenstadt', 5: 'Sonderplätze' };
const chLabel = c => c === 5 ? 'Sonderplatz' : 'Kanal ' + c;
let hpQuery = '';
let hpChan = 0;

/* ---------- Helfer ---------- */

const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eurFmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const eur = n => eurFmt.format(n || 0);
const eur0 = n => Math.round(n || 0) + ' €';
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : 0; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const sum = (arr, k) => arr.reduce((a, x) => a + (x[k] || 0), 0);
const pad = n => String(n).padStart(2, '0');
const hhmm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const DAYS_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const dow = t => (new Date(t).getDay() + 6) % 7; // Montag = 0

function dur(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(m / 60);
  return h > 0 ? h + ' Std ' + (m % 60) + ' Min' : m + ' Min';
}

function activeShift() { return S.shifts.find(s => !s.end) || null; }

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  const first = $('#sheetBody [autofocus]');
  if (first) first.focus();
}
function closeSheet() { $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; }
const sheetOpen = () => !$('#sheet').hidden;

/* ---------- Auswertung ---------- */

// Gearbeitete Stunden im Zeitraum (laufende Schicht zählt bis jetzt)
function workedHours(from, to) {
  let ms = 0;
  for (const s of S.shifts) {
    const a = Math.max(s.start, from);
    const b = Math.min(s.end || to, to);
    if (b > a) ms += b - a;
  }
  return ms / 36e5;
}

function summary(from, to = Date.now()) {
  const rides = S.rides.filter(r => r.t >= from && r.t <= to);
  const rev = sum(rides, 'amount');
  const hours = workedHours(from, to);
  return { rides, rev, count: rides.length, perHour: hours > 0.05 ? rev / hours : 0 };
}

// Umsatz pro gearbeiteter Stunde je Wochentag und 3-Stunden-Block
function heatmap() {
  const worked = DAYS.map(() => new Array(8).fill(0));
  const rev = DAYS.map(() => new Array(8).fill(0));
  const now = Date.now();
  for (const s of S.shifts) {
    let t = s.start;
    const end = s.end || now;
    let guard = 0;
    while (t < end && guard++ < 2000) {
      const d = new Date(t);
      const block = Math.floor(d.getHours() / 3);
      const next = new Date(t);
      next.setHours(block * 3 + 3, 0, 0, 0);
      const stop = Math.min(end, next.getTime());
      if (stop <= t) break;
      worked[dow(t)][block] += stop - t;
      t = stop;
    }
  }
  for (const r of S.rides) rev[dow(r.t)][Math.floor(new Date(r.t).getHours() / 3)] += r.amount;
  let max = 0;
  const cells = DAYS.map((_, d) => worked[d].map((ms, b) => {
    if (ms < 30 * 60000) return null; // unter 30 Minuten: nicht aussagekräftig
    const v = rev[d][b] / (ms / 36e5);
    if (v > max) max = v;
    return v;
  }));
  return { cells, max };
}

function byPlace(rides) {
  const m = new Map();
  for (const r of rides) {
    const k = r.place || 'Ohne Ort';
    const o = m.get(k) || { place: k, count: 0, rev: 0 };
    o.count++; o.rev += r.amount;
    m.set(k, o);
  }
  return [...m.values()].sort((a, b) => b.rev - a.rev);
}

/* ---------- Coach: allgemeine Regeln nach Tageszeit ---------- */

function slotAdvice(now = Date.now()) {
  const d = dow(now);           // 0 = Mo … 6 = So
  const h = new Date(now).getHours();
  const weekendNight = (d === 5 || d === 6) && h < 5;   // Nacht Fr→Sa, Sa→So
  const goingOut = (d === 4 || d === 5) && h >= 20;      // Fr-/Sa-Abend

  if (weekendNight) return {
    title: 'Wochenend-Nacht – stärkste Zeit der Woche',
    places: ['Ringe (Friesenplatz, Rudolfplatz)', 'Zülpicher Straße', 'Altstadt / Heumarkt'],
    text: 'Viele kurze Fahrten hintereinander. Nach dem Absetzen direkt zurück zu den Ringen oder nach Ehrenfeld, nicht am Zielort warten.'
  };
  if (goingOut) return {
    title: 'Ausgeh-Abend',
    places: ['Altstadt / Heumarkt', 'Belgisches Viertel und Ringe', 'Lanxess Arena (bei Veranstaltung)'],
    text: 'Schau nach, wann Konzerte in der Lanxess Arena oder Spiele im Stadion enden – 10 Minuten vorher dort stehen.'
  };
  if (d === 6) {
    if (h < 12) return {
      title: 'Sonntagmorgen',
      places: ['Ringe / Zülpicher Straße (Heimfahrten)', 'Hauptbahnhof', 'Flughafen Köln/Bonn'],
      text: 'Bis etwa 8 Uhr letzte Heimfahrten aus dem Nachtleben, danach Reisende.'
    };
    return {
      title: 'Sonntag ab Mittag',
      places: ['Hauptbahnhof', 'Bahnhof Messe/Deutz', 'Flughafen Köln/Bonn'],
      text: 'Rückreise-Tag: Wochenend-Gäste fahren heim, Pendler und Messegäste kommen am Abend an.'
    };
  }
  if (h < 4) return {
    title: 'Nacht unter der Woche – ruhig',
    places: ['Hauptbahnhof (späte Züge)', 'Uniklinik / Notaufnahmen', 'Hotels am Dom und in Deutz'],
    text: 'Wenig Laufkundschaft. Funk und Vermittlungs-App anlassen und zentral stehen.'
  };
  if (h < 9) return {
    title: 'Frühschicht',
    places: ['Hotels (Dom, Deutz, Messe)', 'Flughafen Köln/Bonn', 'Hauptbahnhof'],
    text: 'Geschäftsreisende und Flughafenfahrten – lange, gut bezahlte Touren. Vorbestellungen sind jetzt am wertvollsten.'
  };
  if (h < 12) return {
    title: 'Vormittag – eher ruhig',
    places: ['Uniklinik (Lindenthal)', 'Krankenhäuser und Arztpraxen', 'Hauptbahnhof'],
    text: 'Arzt- und Krankenfahrten sind planbar. Frag Fahrgäste, ob sie auch eine Rückfahrt brauchen.'
  };
  if (h < 16) return {
    title: 'Mittag',
    places: ['Hauptbahnhof', 'Innenstadt (Neumarkt, Schildergasse)', 'Bahnhof Messe/Deutz'],
    text: 'Schwächere Stunden: gute Zeit für Pause, Tanken und Auto sauber machen.'
  };
  if (h < 20) return {
    title: 'Feierabend-Verkehr',
    places: ['Hauptbahnhof', 'Bahnhof Messe/Deutz', 'Koelnmesse (an Messetagen)'],
    text: 'Pendler, ankommende Reisende und Messegäste. Bei Regen ist die Innenstadt jetzt besonders stark.'
  };
  return {
    title: 'Abend',
    places: ['Altstadt / Heumarkt', 'Hotels', 'Hauptbahnhof (späte Züge)'],
    text: 'Unter der Woche ruhiger als am Wochenende – Standplätze mit Hotels und Gastronomie bevorzugen.'
  };
}

// Ostersonntag (gregorianischer Kalender) – daraus ergeben sich die Karnevalstage
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

// Kölner Besonderheiten im Jahreslauf
function seasonHint(now = Date.now()) {
  const n = new Date(now), m = n.getMonth() + 1, day = n.getDate();
  const e = easter(n.getFullYear());
  const off = k => { const x = new Date(e); x.setDate(x.getDate() + k); return x.getTime(); };
  if (now >= off(-52) && now < off(-46)) return {   // Weiberfastnacht bis Veilchendienstag
    title: 'Straßenkarneval',
    text: 'Sehr viele Fahrten rund um Altstadt, Zülpicher Straße und Südstadt. Achte auf Straßensperrungen und plane Umwege ein.'
  };
  if (m === 11 && day === 11) return {
    title: 'Elfter im Elften',
    text: 'Sessionseröffnung: ab mittags sehr viel los rund um Heumarkt, Altstadt und Zülpicher Straße. Sperrungen beachten.'
  };
  if ((m === 11 && day >= 23) || (m === 12 && day <= 23)) return {
    title: 'Weihnachtsmarkt-Zeit',
    text: 'Abends viele Fahrgäste an den Weihnachtsmärkten: Dom, Heumarkt / Alter Markt, Neumarkt und Rudolfplatz. Dazu Weihnachtsfeiern – Restaurants und Hotels im Blick behalten.'
  };
  return null;
}

// Eigene beste Orte zur aktuellen Zeit (gleicher Tagestyp, gleiche Uhrzeit ± 2 Stunden)
function myBestPlaces(now = Date.now()) {
  const h = new Date(now).getHours();
  const weekend = t => { const d = dow(t), hr = new Date(t).getHours(); return d === 5 || d === 6 || (d === 4 && hr >= 18); };
  const wk = weekend(now);
  const near = S.rides.filter(r => {
    const diff = Math.abs(new Date(r.t).getHours() - h);
    return Math.min(diff, 24 - diff) <= 2 && weekend(r.t) === wk && r.place;
  });
  if (near.length >= 5) return { scope: 'um diese Uhrzeit', list: byPlace(near).slice(0, 3), n: near.length };
  const all = S.rides.filter(r => r.place);
  if (all.length >= 5) return { scope: 'insgesamt', list: byPlace(all).slice(0, 3), n: all.length };
  return { scope: '', list: [], n: S.rides.length };
}

/* ---------- Ansicht: Heute ---------- */

const CHECK = [
  'Wechselgeld dabei (Scheine und Münzen)',
  'Kartenleser geladen und getestet',
  'Tank / Akku voll genug',
  'Auto innen und außen sauber',
  'Handy geladen, Ladekabel dabei',
  'Funk / Vermittlungs-App angemeldet',
  'Quittungsblock und Stift',
  'Wasser und etwas zu essen'
];

function checklistCard() {
  const today = dayKey(Date.now());
  if (S.check.day !== today) { S.check = { day: today, done: {} }; }
  const doneCount = CHECK.filter((_, i) => S.check.done[i]).length;
  return `<section class="card">
    <h2>Vor der Schicht <span class="muted small">${doneCount} von ${CHECK.length}</span></h2>
    ${CHECK.map((c, i) => `<label class="check ${S.check.done[i] ? 'done' : ''}">
      <input type="checkbox" data-check="${i}" ${S.check.done[i] ? 'checked' : ''}><span>${esc(c)}</span>
    </label>`).join('')}
  </section>`;
}

/* ---------- Ordnung: Nebensachen sind zugeklappt, bis man sie antippt ---------- */

// Was aufgeklappt wurde, bleibt offen, solange die App offen ist (die Seite baut sich alle 30 Sekunden neu auf)
const foldOpen = {};
function fold(key, title, hint, inner) {
  if (!inner) return '';
  return `<details class="fold" data-fold="${key}"${foldOpen[key] ? ' open' : ''}>
    <summary><span class="grow"><b>${title}</b>${hint ? `<span class="sub">${esc(hint)}</span>` : ''}</span><span class="fold-x" aria-hidden="true">›</span></summary>
    ${inner}
  </details>`;
}
document.addEventListener('toggle', e => {
  const d = e.target;
  if (d && d.dataset && d.dataset.fold) foldOpen[d.dataset.fold] = d.open;
}, true);

// Sprachansage: kleiner Schalter oben in der Kopfzeile, auf jeder Seite gleich
function voiceTop() {
  let b = $('#voiceTop');
  if (!canSpeak()) { if (b) b.remove(); return; }
  if (!b) {
    b = document.createElement('button');
    b.id = 'voiceTop'; b.type = 'button'; b.dataset.act = 'voiceToggle';
    $('#top').insertBefore(b, $('#clock'));
  }
  const on = !!S.settings.voice;
  b.className = 'voicetop' + (on ? ' on' : '');
  b.textContent = on ? '🔊 Ansage an' : '🔈 Ansage aus';
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
}

// Live-Ticker auf „Heute“: das Wichtigste von jetzt in kurzen Zeilen, das Dringendste oben
function tickerCard(now) {
  // Was groß in der Jetzt-Karte steht, kommt hier nicht noch einmal
  const j = S.trip ? null : jetztPick(now);
  const all = radarItems(now).filter(x => x.prio >= 1 && !(j && j.why === x.text));
  const hot = all.filter(x => x.prio >= 2);
  const list = hot.concat(all.filter(x => x.prio === 1)).slice(0, 4);
  const rest = all.length - list.length;
  const when = x => {
    if (x.kind === 'raus') return 'jetzt';
    // Steht eine Uhrzeit im Text (Zug kommt 23:42, Regen ab 23:10), dann diese zeigen
    const m = x.ev ? null : x.text.match(/[0-9][0-9]:[0-9][0-9]/);
    if (m) return m[0];
    if (!x.ev && x.prio >= 2) return 'jetzt';
    const t = x.ev ? (x.kind === 'laeuft' ? x.ev.end - 20 * 60000 : x.ev.start) : NaN;
    return isFinite(t) && t > now ? hhmm(t) : x.prio >= 2 ? 'jetzt' : 'heute';
  };
  // Kurze Zeilen: vorn der Ort, an dem man stehen soll
  const short = x => {
    const ev = x.ev;
    if (!ev || !ev.titel || !ev.stand || !ev.ort || x.ownSub) return [x.text, x.sub];
    if (x.kind === 'raus') return [`${ev.stand}: Leute kommen raus`, `${ev.titel} · Ende ca. ${hhmm(ev.end)}`];
    if (x.kind === 'laeuft') return [`${ev.stand}: Ende ca. ${hhmm(ev.end)}`, `${ev.titel} · ab ${hhmm(ev.end - 20 * 60000)} dort stehen`];
    if (x.kind === 'anreise') return [`${ev.ort}: Anreise läuft`, `${ev.titel} · Beginn ${hhmm(ev.start)}`];
    return [`${ev.ort}: Beginn ${hhmm(ev.start)}`, `${ev.titel} · Ende ca. ${hhmm(ev.end)}`];
  };
  const row = x => {
    const [a, b] = short(x);
    return `<li class="tk${x.prio >= 3 ? ' hot' : ''}"><span class="tk-t">${when(x)}</span><span class="ico">${x.icon}</span>
      <div class="grow"><b>${esc(a)}</b>${b ? `<div class="sub">${esc(b)}</div>` : ''}</div></li>`;
  };
  const line = (act, icon, text, sub, cls) => `<li class="tk"><button type="button" class="tk-btn" data-act="${act}"><span class="tk-t">${cls || 'jetzt'}</span><span class="ico">${icon}</span>
      <span class="grow"><b>${esc(text)}</b>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</span><span class="more">›</span></button></li>`;

  // Verkehr in einer Zeile
  let stauLine = '';
  if (stau.at) {
    const u = stauSummary(now);
    if (stau.tt) {
      const n = u.ttJam.length, worst = n ? u.ttJam[0].delay : 0;
      stauLine = line('stauMap', '🚦', n ? `${n} ${n === 1 ? 'Stau' : 'Staus'} in Köln` : 'Kein Stau in Köln', n ? `Längster: +${worst} Min · ${ttName(u.ttJam[0])}` : 'Die Straßen sind frei');
    } else stauLine = line('stauMap', '🚦', `${u.jam.length} Stau, ${u.slow.length} zäh`, 'Messstellen der Stadt Köln');
  } else stauLine = line('stauMap', '🚦', 'Verkehr', stau.loading ? 'wird geladen …' : 'Antippen für die Staukarte', '…');

  // Uber in einer Zeile
  const e = [...S.uber].sort((a, b) => b.t - a.t)[0];
  let uberLine;
  if (e && now - e.t <= 30 * 60000) {
    const j = uberJudge(e), min = Math.max(1, Math.round((now - e.t) / 60000));
    const text = { hoch: `Uber hat die Preise erhöht (+${Math.round((j.rel - 1) * 100)} %)`, normal: 'Uber nimmt normale Preise', ruhig: 'Uber ist billiger als sonst', neu: `Uber: ${eur(e.price)}` }[j.lvl];
    uberLine = line('goRadar', j.lvl === 'hoch' ? '🔥' : '🚕', text, `geprüft vor ${min} Min`);
  } else uberLine = line('goRadar', '🚕', 'Uber-Preise prüfen', e ? 'Der letzte Preis ist älter als 30 Minuten' : 'Zeigt dir, ob gerade viel los ist', '?');

  const at = Math.max(radar.bahnAt || 0, radar.rainAt || 0, stau.at || 0);
  return `<section class="card ticker">
    <h2><i class="live-dot"></i>Live-Ticker${at ? ` <span class="muted small">Stand ${hhmm(at)} Uhr</span>` : ''}</h2>
    <ul class="list tk-list">${list.length ? list.map(row).join('') : (j ? '' : '<li class="tk"><span class="tk-t">jetzt</span><span class="ico">✓</span><div class="grow"><b>Nichts Besonderes</b><div class="sub">Normaler Betrieb</div></div></li>')}
      ${stauLine}${uberLine}</ul>
    <button type="button" class="btn" data-act="goRadar" style="margin-top:12px;width:100%">${rest > 0 ? `Noch ${rest} mehr im Radar ›` : 'Alles im Radar ›'}</button>
  </section>`;
}

// Aufbau der Seite „Heute“: oben „Wohin jetzt?“ und der Live-Ticker, dann Schicht und Umsatz.
// Alles andere ist zugeklappt.
function viewToday() {
  const sh = activeShift();
  const now = Date.now();
  const until = now + 8 * 36e5;
  const next = planStops(now, until).find(x => x.t > now);
  const planFold = fold('plan', `🗓️ Dein Plan bis ${hhmm(until)} Uhr`, next ? `Als Nächstes: ${hhmm(next.t)} Uhr ${next.place}` : '', planCard(now));

  if (!sh) {
    const last = S.shifts.filter(s => s.end).sort((a, b) => b.end - a.end)[0];
    let lastFold = '';
    if (last) {
      const rides = S.rides.filter(r => r.shiftId === last.id);
      const rev = sum(rides, 'amount');
      const hrs = (last.end - last.start) / 36e5;
      lastFold = fold('last', '📊 Letzte Schicht', `${DAYS[dow(last.start)]} ${hhmm(last.start)}–${hhmm(last.end)} · ${eur(rev)}`, `<section class="card">
        <table class="t">
          <tr><td>Umsatz</td><td><b>${eur(rev)}</b></td></tr>
          <tr><td>Trinkgeld</td><td>${eur(sum(rides, 'tip'))}</td></tr>
          <tr><td>Fahrten</td><td>${rides.length}</td></tr>
          <tr><td>Umsatz pro Stunde</td><td>${hrs > 0.05 ? eur(rev / hrs) : '–'}</td></tr>
        </table>
      </section>`);
    }
    const introFold = S.shifts.length ? '' : fold('intro', '❓ So funktioniert es', 'In 3 Schritten erklärt', `<section class="card">
      <p>1. Tippe auf <b>Schicht starten</b>, wenn du losfährst.</p>
      <p>2. Trage nach <b>jeder Fahrt</b> den Betrag und den Einstiegsort ein – das dauert 5 Sekunden.</p>
      <p>3. Der <b>Coach</b> zeigt dir danach, wo und wann du am meisten verdienst.</p>
    </section>`);
    const check = checklistCard();
    const checkFold = fold('check', '✅ Vor der Schicht', `${CHECK.filter((_, i) => S.check.done[i]).length} von ${CHECK.length} erledigt`, check);
    return `${jetztCard(now)}${backupCard(now)}${tickerCard(now)}${planFold}
      <section class="card shiftline"><span class="muted">Keine Schicht aktiv</span>
        <button class="btn" data-act="shiftStart">Schicht starten</button></section>
      ${checkFold}${lastFold}${introFold}`;
  }

  const rides = S.rides.filter(r => r.shiftId === sh.id).sort((a, b) => b.t - a.t);
  const rev = sum(rides, 'amount');
  const tips = sum(rides, 'tip');
  const hrs = (now - sh.start) / 36e5;
  const perH = hrs > 0.05 ? rev / hrs : 0;
  const goal = S.settings.goal;
  const pct = goal > 0 ? Math.min(100, rev / goal * 100) : 0;
  const idleSince = S.stand ? S.stand.since : (rides[0] ? rides[0].t : sh.start);
  const idleMin = Math.floor((now - idleSince) / 60000);
  const mins = t => Math.max(0, Math.floor((now - t) / 60000));

  // Drei Zustände: Fahrt läuft / stehe am Halteplatz / frei
  let actionBlock;
  if (S.trip) {
    actionBlock = `<section class="card hint good">
        <h2>Fahrt läuft seit ${mins(S.trip.start)} Min</h2>
        <p>Ab <b>${esc(S.trip.place)}</b> · gewartet ${S.trip.wait} Min</p>
        <div class="stack">
          <button class="btn primary big" data-act="tripEnd">Fahrt beenden – Preis eintragen</button>
          <button class="btn ghost" data-act="tripCancel">Fahrt verwerfen</button>
        </div></section>`;
  } else if (S.stand) {
    actionBlock = `<section class="card hint">
        <h2>Du stehst an: ${esc(S.stand.name)}</h2>
        <p>Seit ${mins(S.stand.since)} Min</p>
        <div class="stack">
          <button class="btn primary big" data-act="tripStart">Fahrgast eingestiegen</button>
          <div class="row"><button class="btn" data-act="standPick">Platz wechseln</button>
          <button class="btn" data-act="standLeave">Platz verlassen</button></div>
        </div></section>`;
  } else {
    actionBlock = `<section class="card">
        <h2>Was machst du gerade?</h2>
        <div class="stack">
        <button class="btn primary big" data-act="standPick">📍 Ich stehe an einem Halteplatz</button>
        <button class="btn" data-act="rideNew">＋ Fahrt ohne Halteplatz eintragen</button></div></section>`;
  }

  let goalLine = '';
  if (goal > 0) {
    if (rev >= goal) goalLine = 'Tagesziel erreicht – alles ab jetzt ist Bonus.';
    else if (perH > 0) goalLine = `Noch ${eur(goal - rev)} – bei diesem Tempo in ca. ${dur((goal - rev) / perH * 36e5)}.`;
    else goalLine = `Noch ${eur(goal - rev)} bis zum Tagesziel.`;
  }

  const idleCard = S.trip || idleMin < 20 ? '' : idleCardHtml(now, idleMin);
  const facts = [`${rides.length} ${rides.length === 1 ? 'Fahrt' : 'Fahrten'}`, perH ? `${eur0(perH)} pro Stunde` : '', tips ? `${eur0(tips)} Trinkgeld` : '', `seit ${dur(now - sh.start)}`].filter(Boolean).join(' · ');
  const ridesFold = fold('rides', '🧾 Fahrten dieser Schicht', rides.length ? `${rides.length} ${rides.length === 1 ? 'Fahrt' : 'Fahrten'} · ${eur(rev)}` : 'Noch keine Fahrt eingetragen', `<section class="card">
      ${rides.length ? `<ul class="list">${rides.map(r => `<li>
          <div class="grow"><div>${esc(r.place || 'Ohne Ort')}</div>
            <div class="sub">${hhmm(r.t)} · ${esc(r.pay)} · ${esc(r.src)}${r.wait != null ? ' · gewartet ' + r.wait + ' Min' : ''}</div></div>
          <div class="amt">${eur(r.amount)}${r.tip ? `<div class="sub">+ ${eur(r.tip)}</div>` : ''}</div>
          <button class="x" data-act="rideDel" data-id="${r.id}" aria-label="Fahrt löschen">✕</button>
        </li>`).join('')}</ul>` : '<p class="muted">Noch keine Fahrt eingetragen.</p>'}
    </section>`);

  return `${S.trip ? actionBlock : jetztCard(now)}
    ${idleCard}
    ${tickerCard(now)}
    ${S.trip ? '' : actionBlock}
    <div class="kpis">
      <div class="kpi big">
        <div class="label">Umsatz diese Schicht</div>
        <div class="value">${eur(rev)}</div>
        ${goal > 0 ? `<div class="bar ${rev >= goal ? 'done' : ''}"><i style="width:${pct.toFixed(1)}%"></i></div>
        <div class="muted small">${esc(goalLine)}</div>` : ''}
        <div class="kpi-facts">${esc(facts)}</div>
      </div>
    </div>
    ${planFold}
    ${ridesFold}
    <button class="btn danger" data-act="shiftEnd">Schicht beenden</button>`;
}

function rideForm(trip) {
  const pays = ['Bar', 'Karte', 'App'];
  const srcs = ['Halteplatz', 'Winker', 'Funk', 'App', 'Stammkunde'];
  const lastSrc = trip ? 'Halteplatz' : S.last.src;
  const names = [...new Set(HP.map(p => p.name))];
  const placeBlock = trip
    ? `<p>Einstieg: <b>${esc(trip.place)}</b> · gewartet ${trip.wait} Min · Fahrt ${Math.max(0, Math.round((Date.now() - trip.start) / 60000))} Min</p>`
    : `<span class="muted small">Wo ist der Fahrgast eingestiegen?</span>
      <div class="chips">${S.settings.places.map(p => `<label class="chip"><input type="radio" name="place" value="${esc(p)}"><span>${esc(p)}</span></label>`).join('')}</div>
      <label class="f"><span>Anderer Ort oder Halteplatz – tippen zum Suchen (wird gemerkt)</span>
        <input name="placeNew" type="text" maxlength="40" list="hpNames"></label>
      <datalist id="hpNames">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  return `<h2>${trip ? 'Fahrt beenden' : 'Fahrt eintragen'}</h2>
    <form data-form="ride" data-trip="${trip ? 1 : 0}" autocomplete="off">
      <label class="f"><span>Fahrpreis in Euro</span>
        <input class="money" name="amount" type="text" inputmode="decimal" placeholder="0,00" autofocus required></label>
      <label class="f"><span>Trinkgeld in Euro (freiwillig)</span>
        <input name="tip" type="text" inputmode="decimal" placeholder="0,00"></label>
      <span class="muted small">Bezahlt mit</span>
      <div class="seg">${pays.map(p => `<label class="chip"><input type="radio" name="pay" value="${p}" ${S.last.pay === p ? 'checked' : ''}><span>${p}</span></label>`).join('')}</div>
      ${placeBlock}
      <span class="muted small">Wie kam die Fahrt?</span>
      <div class="chips">${srcs.map(p => `<label class="chip"><input type="radio" name="src" value="${p}" ${lastSrc === p ? 'checked' : ''}><span>${p}</span></label>`).join('')}</div>
      <div class="row">
        <button type="button" class="btn ghost" data-act="sheetClose">Abbrechen</button>
        <button type="submit" class="btn primary">Speichern</button>
      </div>
    </form>`;
}

/* ---------- Ansicht: Coach ---------- */

const TIPS = [
  'Trage jede Fahrt sofort ein. Nur so lernt die App, wo und wann du am meisten verdienst.',
  'Steh nie länger als 20 bis 30 Minuten ohne Fahrt am selben Platz – wechsle den Standort.',
  'Lass Funk und Vermittlungs-App immer an. Mehr Kanäle bedeuten weniger Leerlauf.',
  'Baue Stammkunden auf: Visitenkarte mitgeben und Vorbestellungen annehmen (Flughafen, Arzt, Dialyse).',
  'Biete immer Kartenzahlung an. Viele Fahrgäste haben kein Bargeld dabei.',
  'Freundlich sein, sauberes Auto, beim Gepäck helfen – das bringt das meiste Trinkgeld.',
  'Prüfe jeden Tag: Was läuft in der Lanxess Arena, auf der Koelnmesse und im RheinEnergieStadion? Das Ende einer Veranstaltung bringt viele Fahrten auf einmal.',
  'Regen, Kälte und Ausfälle bei KVB oder Bahn erhöhen die Nachfrage. An solchen Tagen lohnt es sich, länger zu fahren.',
  'Lege Pause und Tanken in deine schwachen Stunden (siehe Tabelle „Deine starken Zeiten“).',
  'Lehne kurze Fahrten nicht ab. Im Pflichtfahrgebiet musst du befördern – und viele kurze Fahrten bringen oft mehr pro Stunde als langes Warten.',
  'Das Kölner Pflichtfahrgebiet ist groß: Es reicht unter anderem bis Bonn, Düsseldorf, Leverkusen und in den Rhein-Erft-Kreis. Das sind lange Fahrten zum vollen Tarif.',
  'Bei mehr als 4 Fahrgästen oder bestelltem Großraumtaxi gilt der erhöhte Grundpreis (siehe Rechner).',
  'Liegt das Ziel außerhalb des Pflichtfahrgebiets, musst du den Fahrgast vor der Abfahrt darauf hinweisen und den Preis für die ganze Strecke vereinbaren.',
  'Du musst laut Tarif nicht länger als 15 Minuten auf einen Fahrgast warten.',
  'Fahre den kürzesten Weg, außer der Fahrgast wünscht einen anderen. Im Zweifel kurz fragen.',
  'Biete immer eine Quittung an.',
  'Bediene das Handy nur im Stand.'
];

/* ---------- Weihnachtsmärkte (feste Termine) ---------- */

// Kölner Weihnachtsmärkte 2026/27 nach Angaben der Veranstalter (Stand Nov. 2026).
// tage: [von, bis, Schlusszeit Mo..So]; 24./25.12. und 31.12./1.1. sind sicherheitshalber ausgelassen.
const WM_SPAET = [21, 21, 21, 21, 22, 22, 21];   // So–Do 21 Uhr, Fr+Sa 22 Uhr
const WM_2026 = [
  { name: 'Weihnachtsmarkt am Dom', kurz: 'Dom', stand: 'Hauptbahnhof', pos: [50.9406, 6.9585],
    tage: [['2026-11-16', '2026-12-23', [21, 21, 21, 22, 22, 22, 21]]] },
  { name: 'Heinzels Wintermärchen (Alter Markt / Heumarkt)', kurz: 'Altstadt', stand: 'Heumarkt', pos: [50.9372, 6.9598],
    tage: [['2026-11-23', '2026-12-23', [22, 22, 22, 22, 22, 22, 22]], ['2026-12-26', '2026-12-30', [22, 22, 22, 22, 22, 22, 22]],
      ['2027-01-02', '2027-01-10', [21, 21, 21, 21, 21, 21, 21]]] },
  { name: 'Markt der Engel (Neumarkt)', kurz: 'Neumarkt', stand: 'Neumarkt', pos: [50.9358, 6.9468],
    tage: [['2026-11-16', '2026-12-23', WM_SPAET]] },
  { name: 'Nikolausdorf (Rudolfplatz)', kurz: 'Rudolfplatz', stand: 'Rudolfplatz', pos: [50.9365, 6.9402],
    tage: [['2026-11-16', '2026-12-23', WM_SPAET]] },
  { name: 'Hafen-Weihnachtsmarkt (Schokoladenmuseum)', kurz: 'Hafen', stand: 'Rheinau', pos: [50.9322, 6.9640],
    tage: [['2026-11-13', '2026-12-23', WM_SPAET], ['2026-12-26', '2026-12-30', [21, 21, 21, 21, 21, 21, 21]],
      ['2027-01-02', '2027-01-03', [21, 21, 21, 21, 21, 21, 21]]] }
];

// Märkte, die heute offen sind, sortiert nach Schlusszeit
function wmToday(now) {
  const k = dayKey(now), wd = dow(now);
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const out = [];
  for (const m of WM_2026) {
    const r = m.tage.find(([von, bis]) => k >= von && k <= bis);
    if (!r) continue;
    out.push({ m, open: d0.getTime() + (m.kurz === 'Dom' && wd === 5 ? 10 : 11) * 36e5, close: d0.getTime() + r[2][wd] * 36e5 });
  }
  return out.sort((a, b) => a.close - b.close);
}

// Ein Eintrag im Radar für alle Märkte zusammen
function wmRadarItems(now) {
  const wm = wmToday(now);
  if (!wm.length) return [];
  const first = wm[0].close, last = wm[wm.length - 1].close;
  if (now > last + 40 * 60000) return [];
  const list = wm.map(x => `${hhmm(x.close)} ${x.m.kurz} (Platz ${x.m.stand})`).join(' · ');
  const ev = { start: wm[0].open, end: first, titel: `${wm.length} Weihnachtsmärkte schließen`, ort: 'Weihnachtsmärkte', stand: '', groesse: 'XL', art: 'Weihnachtsmarkt' };
  if (now >= first - 20 * 60000) {
    const next = wm.find(x => now <= x.close + 40 * 60000) || wm[0];
    return [{ ev, kind: 'raus', prio: 3, icon: '🎄', text: 'Jetzt hin: Weihnachtsmärkte schließen', sub: list, stand: next.m.stand }];
  }
  return [{ ev, ownSub: true, prio: 1, icon: '🎄', text: `Heute: Weihnachtsmärkte schließen ${hhmm(first)}–${hhmm(last)} Uhr`, sub: list }];
}

function wmTimelineRow(now) {
  const wm = wmToday(now);
  if (!wm.length) return null;
  const first = wm[0].close, last = wm[wm.length - 1].close;
  if (last + 40 * 60000 <= now) return null;
  return { start: first - 3 * 36e5, end: first, hot0: first - 20 * 60000, hot1: last + 40 * 60000, c: 'wm', xl: true,
    lab: first === last ? `${hhmm(first)} Märkte` : `${hhmm(first)}–${hhmm(last)} Märkte` };
}

function wmMapEvents(now) {
  return wmToday(now).filter(x => now <= x.close + 40 * 60000).map(x => ({ lat: x.m.pos[0], lon: x.m.pos[1], titel: x.m.name,
    ort: x.m.name, art: 'Weihnachtsmarkt', start: x.open, end: x.close, groesse: 'L' }));
}

/* ---------- Deine eigenen Zahlen je Platz und Tageszeit ---------- */

const isWeekendT = t => { const d = dow(t), hr = new Date(t).getHours(); return d === 5 || d === 6 || (d === 4 && hr >= 18); };
const PLAN_FENSTER = [['Früh', 5, 10], ['Tag', 10, 16], ['Abend', 16, 22], ['Nacht', 22, 5]];
const inWin = (t, f) => { const h = new Date(t).getHours(); return f[1] < f[2] ? h >= f[1] && h < f[2] : h >= f[1] || h < f[2]; };

// Dein bester Platz um diese Uhrzeit (gleicher Tagestyp, ± 2 Stunden)
function myBestNow(now) {
  return standStats(slotFilter(now)).filter(o => o.rides >= MIN_RIDES).sort((a, b) => b.perHour - a.perHour)[0] || null;
}

// Eine Zeile im Fenster eines Halteplatzes: deine Zahlen dort
function myStandLine(name, now) {
  const all = standStats(null).find(o => o.place === name);
  if (!all || !all.rides) return '';
  const slot = standStats(slotFilter(now)).find(o => o.place === name);
  return `<div class="sub mine">⭐ Deine Zahlen: ${all.rides} ${all.rides === 1 ? 'Fahrt' : 'Fahrten'} · Ø ${Math.round(all.avgWait)} Min warten · <b>${eur0(all.perHour)}/Std</b>${slot && slot.rides >= 2 ? ` (um diese Zeit ${eur0(slot.perHour)}/Std)` : ''}</div>`;
}

function myBestRow(mb, p) {
  const inner = `<span class="rank star">⭐</span>
      <span class="grow"><b>${esc(mb.place)}</b><span class="sub">Dein bester Platz um diese Zeit: ${eur0(mb.perHour)}/Std aus ${mb.rides} Fahrten</span></span>`;
  return p ? `<li class="tp"><button type="button" class="toprow" data-act="mapGo" data-name="${esc(mb.place)}">${inner}<span class="more">Zeigen ›</span></button></li>`
    : `<li class="tp"><div class="toprow">${inner}</div></li>`;
}

// Coach: dein bester Platz je Tageszeit, Werktag und Wochenende
function myPlanCard(now) {
  const measured = S.rides.filter(r => r.wait != null && r.place).length;
  const cell = (wk, f) => {
    const best = standStats(t => isWeekendT(t) === wk && inWin(t, f)).filter(o => o.rides >= MIN_RIDES).sort((a, b) => b.perHour - a.perHour)[0];
    const cur = isWeekendT(now) === wk && inWin(now, f);
    return `<td class="${cur ? 'cur' : ''}">${best ? `<b>${esc(best.place)}</b><br><span class="eurh">${eur0(best.perHour)}/Std</span> <span class="muted small">(${best.rides})</span>` : '<span class="muted">–</span>'}</td>`;
  };
  return `<section class="card">
    <h2>⭐ Dein persönlicher Plan</h2>
    <p class="muted small">Dein bester Halteplatz je Tageszeit – nur aus deinen eigenen Fahrten (€ pro Stunde, Wartezeit mitgerechnet). Der gelbe Rahmen ist jetzt.</p>
    <table class="t plan"><tr><th></th><th>Werktag</th><th>Wochenende</th></tr>
      ${PLAN_FENSTER.map(f => `<tr><td>${f[0]}<br><span class="muted small">${f[1]}–${f[2]} Uhr</span></td>${cell(false, f)}${cell(true, f)}</tr>`).join('')}
    </table>
    <p class="muted small" style="margin-top:8px">${measured} gemessene ${measured === 1 ? 'Fahrt' : 'Fahrten'}. ${measured < 30
      ? `Ab ca. 30 werden die Zahlen verlässlich. Ein Feld füllt sich ab ${MIN_RIDES} Fahrten am selben Platz. Trage Fahrten über „Ich stehe an einem Halteplatz“ ein, dann misst die App die Wartezeit mit.`
      : 'Je mehr Fahrten, desto genauer.'}</p>
  </section>`;
}

function viewCoach() {
  const now = Date.now();
  const adv = slotAdvice(now);
  const best = myBestPlaces(now);
  const hm = heatmap();
  const season = seasonHint(now);

  const bestCard = best.list.length
    ? `<section class="card hint good">
        <h2>Deine besten Orte ${esc(best.scope)}</h2>
        <ul class="list">${best.list.map((p, i) => `<li>
          <span class="rank">${i + 1}</span>
          <div class="grow"><div>${esc(p.place)}</div><div class="sub">${p.count} Fahrten · Ø ${eur(p.rev / p.count)}</div></div>
          <div class="amt">${eur(p.rev)}</div></li>`).join('')}</ul>
        <p class="muted small">Aus ${best.n} eigenen Fahrten berechnet.</p>
      </section>`
    : `<section class="card">
        <h2>Deine besten Orte</h2>
        <p class="muted">Noch zu wenig Daten (${best.n} von 5 Fahrten). Trage jede Fahrt mit Einstiegsort ein – dann zeigt dir die App hier deine stärksten Plätze.</p>
      </section>`;

  const blocks = ['0', '3', '6', '9', '12', '15', '18', '21'];
  const anyHeat = hm.max > 0;
  const heat = `<div class="heat">
      <div></div>${blocks.map(b => `<div class="h">${b}</div>`).join('')}
      ${DAYS.map((d, i) => `<div class="r">${d}</div>` + hm.cells[i].map(v => {
        if (v == null) return '<div class="c empty">·</div>';
        const a = hm.max > 0 ? 0.25 + 0.75 * (v / hm.max) : 0.25;
        return `<div class="c" style="background:rgba(255,204,0,${a.toFixed(2)})">${Math.round(v)}</div>`;
      }).join('')).join('')}
    </div>`;

  return `${radarBanner(now)}${aiCard()}
    <section class="card hint">
      <h2>Jetzt: ${DAYS_LONG[dow(now)]}, ${hhmm(now)} Uhr</h2>
      <p><b>${esc(adv.title)}</b></p>
      <ul class="list">${adv.places.map((p, i) => `<li><span class="rank">${i + 1}</span><div class="grow">${esc(p)}</div></li>`).join('')}</ul>
      <p class="small">${esc(adv.text)}</p>
    </section>
    ${season ? `<section class="card hint warn"><h2>Gerade in Köln: ${esc(season.title)}</h2><p>${esc(season.text)}</p></section>` : ''}
    ${myPlanCard(now)}
    ${standCard(now)}
    ${potentialCard(now)}
    ${dayTipsCard(now)}
    ${sourceCard()}
    ${uberCoachCard(now)}
    ${bestCard}
    <section class="card">
      <h2>Deine starken Zeiten</h2>
      <p class="muted small">Umsatz pro gearbeiteter Stunde in Euro – nach Wochentag und Uhrzeit (Beginn des 3-Stunden-Blocks). Je heller, desto besser.</p>
      ${heat}
      ${anyHeat ? '' : '<p class="muted small" style="margin-top:10px">Die Tabelle füllt sich mit jeder Schicht.</p>'}
    </section>
    <section class="card">
      <details class="tips-more"><summary>${TIPS.length} Regeln für mehr Umsatz in Köln</summary>
        <ol class="tips">${TIPS.map(t => `<li>${esc(t)}</li>`).join('')}</ol>
      </details>
    </section>`;
}

/* ---------- Eigener Standort (GPS) ---------- */

// Der Standort bleibt im Arbeitsspeicher dieses Geräts: Er wird nicht gespeichert und nirgendwohin gesendet.
let myPos = null; // { lat, lon, acc, t }

function distM(a, b) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtDist = m => m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km';
const posFresh = () => !!myPos && Date.now() - myPos.t < 10 * 60000;

function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Dieses Gerät kann keinen Standort liefern.'));
    navigator.geolocation.getCurrentPosition(
      p => { myPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; resolve(myPos); },
      e => reject(new Error(e.code === 1 ? 'Standort nicht erlaubt. Bitte im Handy für diese App freigeben.'
        : e.code === 3 ? 'Der Standort hat zu lange gedauert. Bitte noch einmal versuchen.'
        : 'Der Standort ist gerade nicht verfügbar.')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
  });
}

function nearby(limit) {
  if (!myPos) return [];
  const me = [myPos.lat, myPos.lon];
  return HP.filter(p => p.pos).map(p => ({ p, d: distM(me, p.pos) })).sort((a, b) => a.d - b.d).slice(0, limit);
}

// Manche Plätze gelten nur zu bestimmten Zeiten, z. B. „6–22“ oder über Mitternacht „22–6“
function hpOpenNow(p, now = Date.now()) {
  if (!p.hrs) return true;
  const [a, b] = p.hrs.split('–').map(Number);
  const h = new Date(now).getHours();
  return a < b ? h >= a && h < b : h >= a || h < b;
}

/* ---------- Umfeld und geschätztes Potenzial (aus Kartendaten, keine Messung) ---------- */

// Gewicht je Art und Tageszeit: [Nacht 0–4, Früh 4–9, Vormittag 9–12, Mittag 12–16, Feierabend 16–20, Abend 20–24].
// „frei“ gilt an freien Tagen bzw. in Ausgeh-Nächten, „satt“ = ab so vielen Einrichtungen zählt mehr kaum noch.
// Das sind Erfahrungs-Annahmen, keine gemessenen Umsätze – eigene Messungen sind immer genauer.
const POTENZIAL = {
  bahnhof:      { label: ['Bahnhof', 'Bahnhöfe'],             tag: [1.5, 2.5, 2, 2, 3, 2.5],     frei: [2, 1.5, 2, 2, 2.5, 2.5],     satt: 2 },
  hotel:        { label: ['Hotel', 'Hotels'],                 tag: [0.5, 3, 1.5, 1, 2, 2],       frei: [1, 2, 2, 1, 1.5, 2],         satt: 8 },
  // „Klinik“ in den Kartendaten sind oft kleine Praxiskliniken – die großen Krankenhäuser stehen unten bei HUBS
  klinik:       { label: ['Klinik', 'Kliniken'],              tag: [0.5, 1, 2, 1.8, 1.3, 0.5],   frei: [0.5, 0.5, 1.2, 1.2, 1, 0.5], satt: 3 },
  bahnbetrieb:  { label: ['Bahn-Betrieb', 'Bahn-Betriebe'],   tag: [2, 2, 1, 1, 1.5, 1.5],       frei: [2, 1.5, 1, 1, 1, 1.5],       satt: 2 },
  event:        { label: ['Veranstaltungsort', 'Veranstaltungsorte'], tag: [0.5, 0, 0.3, 0.5, 1, 3], frei: [1, 0, 0.5, 1, 1.5, 3],   satt: 4, party: true },
  nacht:        { label: ['Lokal', 'Lokale'],                 tag: [1.5, 0, 0, 0.2, 0.5, 2],     frei: [4, 0.5, 0, 0.3, 1, 3],       satt: 25, party: true },
  restaurant:   { label: ['Restaurant', 'Restaurants'],       tag: [0.2, 0, 0.2, 0.7, 0.5, 1.5], frei: [0.5, 0, 0.3, 1, 1, 2],       satt: 30, party: true },
  buero:        { label: ['Büro', 'Büros'],                   tag: [0, 1, 1.5, 1.5, 2.5, 0.5],   frei: [0, 0, 0.2, 0.2, 0.2, 0],     satt: 40 },
  versicherung: { label: ['Versicherung', 'Versicherungen'],  tag: [0, 0.5, 1, 1, 1.5, 0.2],     frei: [0, 0, 0, 0, 0, 0],           satt: 3 },
  industrie:    { label: ['Betrieb', 'Betriebe'],             tag: [0.3, 1, 0.5, 1, 1, 0.7],     frei: [0.2, 0.3, 0.2, 0.3, 0.3, 0.3], satt: 3 },
  pflege:       { label: ['Pflegeheim', 'Pflegeheime'],       tag: [0, 0.5, 1.5, 1.5, 0.5, 0],   frei: [0, 0.3, 1, 1, 0.5, 0],       satt: 2 },
  arzt:         { label: ['Arztpraxis', 'Arztpraxen'],        tag: [0, 0.5, 2, 1.5, 1, 0],       frei: [0, 0, 0.2, 0.2, 0, 0],       satt: 15 },
  einkauf:      { label: ['Einkaufszentrum', 'Einkaufszentren'], tag: [0, 0, 1, 1.5, 1.5, 0.3],  frei: [0, 0, 1.5, 2, 1.5, 0.3],     satt: 2 },
  uni:          { label: ['Hochschule', 'Hochschulen'],       tag: [0, 0.3, 0.5, 0.5, 0.5, 0.2], frei: [0, 0, 0, 0, 0, 0],           satt: 2 }
};
const HAS_UMFELD = HP.some(p => p.env);

// Große Verkehrsknoten: Das Zählen von Einrichtungen unterschätzt sie, weil ein Fernbahnhof oder
// ein Flughafen nur „eine“ Einrichtung ist, aber den ganzen Tag Reisende mit Gepäck bringt.
const HUBS = {
  'Hauptbahnhof': { label: 'Fernbahnhof', tag: [2, 3, 3, 2.5, 3.5, 3], frei: [2.5, 2, 2.5, 3, 3.5, 3] },
  'Breslauer Platz': { label: 'Fernbahnhof', tag: [1.5, 2.5, 2.5, 2, 3, 2.5], frei: [2, 1.5, 2, 2.5, 3, 2.5] },
  'Deutz Bhf': { label: 'Fernbahnhof', tag: [1.5, 2.5, 2.5, 2, 3, 2.5], frei: [1.5, 1.5, 2, 2.5, 3, 2] },
  'Flughafen': { label: 'Flughafen', tag: [0.3, 5.5, 3.5, 3.5, 4, 3], frei: [0.3, 5, 4, 4, 4, 3] },
  // Große Krankenhäuser: vormittags Entlassungen, Arzt- und Ambulanztermine, nachmittags Besucher
  'Uniklinik': { label: 'Großklinik', tag: [0.2, 1.5, 7, 5, 3, 0.5], frei: [0.2, 0.5, 3, 3, 2, 0.3] },
  'Klinikum': { label: 'Großklinik', tag: [0.2, 1.2, 6, 4.5, 2.5, 0.4], frei: [0.2, 0.4, 2.5, 2.5, 1.5, 0.3] },
  'Holweide': { label: 'Krankenhaus', tag: [0.2, 1, 4.5, 3.5, 2, 0.3], frei: [0.2, 0.3, 1.5, 1.5, 1, 0.2] },
  'Porz-Krhs.': { label: 'Krankenhaus', tag: [0.2, 1, 4.5, 3.5, 2, 0.3], frei: [0.2, 0.3, 1.5, 1.5, 1, 0.2] },
  'Hildegardis': { label: 'Krankenhaus', tag: [0.2, 1, 4.5, 3.5, 2, 0.3], frei: [0.2, 0.3, 1.5, 1.5, 1, 0.2] },
  'Hohenlind': { label: 'Krankenhaus', tag: [0.2, 1, 4.5, 3.5, 2, 0.3], frei: [0.2, 0.3, 1.5, 1.5, 1, 0.2] }
};

function potential(p, now = Date.now()) {
  if (!p.env) return null;
  const d = dow(now), h = new Date(now).getHours();
  const slot = h < 4 ? 0 : h < 9 ? 1 : h < 12 ? 2 : h < 16 ? 3 : h < 20 ? 4 : 5;
  const freeDay = d >= 5;                                                   // Samstag, Sonntag
  const partyTime = ((d === 5 || d === 6) && h < 5) || ((d === 4 || d === 5) && h >= 20);
  const parts = [];
  let score = 0;
  for (const k of UMFELD_ARTEN) {
    const n = p.env[k];
    if (!n) continue;
    const def = POTENZIAL[k];
    const wgt = (def.party ? partyTime : freeDay) ? def.frei[slot] : def.tag[slot];
    const v = wgt * Math.min(1, Math.sqrt(n / def.satt));
    if (v > 0) { score += v; parts.push({ k, v, label: def.label[n === 1 ? 0 : 1] }); }
  }
  const hub = HUBS[p.name];
  if (hub) {
    const v = freeDay ? hub.frei[slot] : hub.tag[slot];
    if (v > 0) { score += v; parts.push({ k: 'hub', v, label: hub.label }); }
  }
  parts.sort((a, b) => b.v - a.v);
  return { score, why: parts.slice(0, 2).map(x => x.label) };
}

// Kurzbeschreibung des Umfelds, wichtigste Arten zuerst
function envLine(p, max = 5) {
  if (!p.env) return '';
  return UMFELD_ARTEN.filter(k => p.env[k] > 0).slice(0, max)
    .map(k => p.env[k] === 1 ? POTENZIAL[k].label[0] : `${p.env[k]} ${POTENZIAL[k].label[1]}`).join(' · ');
}

// Plätze „nur bei Veranstaltungen/Bedarf“ fehlen hier: Ob gerade etwas stattfindet, weiß die App nicht.
function potentialRanking(now, list, limit) {
  return list.filter(p => p.env && !p.note && hpOpenNow(p, now)).map(p => ({ p, pot: potential(p, now) }))
    .filter(x => x.pot.score > 0).sort((a, b) => b.pot.score - a.pot.score).slice(0, limit);
}

// ---- Tagsüber-Plan: je Zeitfenster die besten Stände, über die Stadt verteilt ----
const TAG_FENSTER = [
  { von: 6, bis: 9, name: 'Früh', icon: '🌅', tip: 'Flughafen- und Bahnhofsfahrten aus Hotels, Geschäftsreisende' },
  { von: 9, bis: 12, name: 'Vormittag', icon: '🏥', tip: 'Arzttermine, Entlassungen aus Kliniken, Behörden' },
  { von: 12, bis: 15, name: 'Mittag', icon: '🍽️', tip: 'Eher ruhig – Bahnhof, Einkaufen, Kliniken; gute Zeit für Pause' },
  { von: 15, bis: 18, name: 'Nachmittag', icon: '🏢', tip: 'Feierabend, Rückreisende, Kliniken-Besucher' }
];

// Nicht fünfmal die Altstadt: ein Stand wird nur genommen, wenn er mindestens 800 m von den schon gewählten entfernt ist
function diverse(ranked, n, minDist = 800) {
  const out = [];
  for (const x of ranked) {
    if (!x.p.pos || out.some(o => distM(o.p.pos, x.p.pos) < minDist)) continue;
    out.push(x);
    if (out.length >= n) break;
  }
  return out;
}

function dayPlan(dayStart, messen) {
  return TAG_FENSTER.map(f => {
    const t = dayStart + ((f.von + f.bis) / 2) * 36e5;
    const picks = diverse(potentialRanking(t, HP, 40), 3).map(x => ({ name: x.p.name, why: x.pot.why.join(', ') }));
    // Messe-Tage: Messeschluss am Nachmittag geht vor
    if (f.von === 15 && messen && messen.length && dow(dayStart) !== 6) picks.unshift({ name: 'Messe Nord / Süd', why: 'Messeschluss 16–19 Uhr' });
    return Object.assign({}, f, { picks: picks.slice(0, 3) });
  });
}

function dayPlanHtml(dayStart, messen) {
  if (!HAS_UMFELD) return '';
  return `<div class="dayplan"><div class="muted small"><b>☀️ Tagsüber</b> – beste Stände:</div>
    ${dayPlan(dayStart, messen).map(f => `<div class="slot"><span class="when">${f.icon} ${pad(f.von)}–${pad(f.bis)}</span>
      <span class="grow">${f.picks.map(p => `<b>${esc(p.name)}</b> <span class="muted small">(${esc(p.why)})</span>`).join(' · ')}</span></div>`).join('')}
  </div>`;
}

const TAG_TIPPS = [
  ['Früh ab 5 Uhr', 'Hotels in Innenstadt und Deutz: Gäste fahren zum Flughafen und zum ersten ICE. Das sind oft die längsten Fahrten des Tages. Nimm am Vorabend Vorbestellungen an.'],
  ['Kliniken am Vormittag', 'Zwischen 9 und 13 Uhr werden Patienten entlassen und Arzttermine wahrgenommen – Uniklinik, Merheim, Holweide, Porz. Frag immer, ob auch eine Rückfahrt gebraucht wird.'],
  ['Stammkunden aufbauen', 'Dialyse, Bestrahlung, Physiotherapie: Viele Patienten fahren mehrmals pro Woche zur gleichen Zeit. Visitenkarte geben – daraus werden feste, planbare Fahrten.'],
  ['Krankenfahrten mit Schein', 'Fahrten mit Transportschein der Krankenkasse rechnet dein Unternehmen ab. Frag deinen Chef, mit welchen Kassen er Verträge hat und was du dafür mitnehmen musst.'],
  ['Hotels kennen', 'Check-out ist meist 7–11 Uhr. Ein freundliches Wort an der Rezeption bringt dir später Vorbestellungen zum Flughafen.'],
  ['Hauptbahnhof tagsüber', 'Fast immer Fahrgäste mit Gepäck. Bei Bahnstreik oder Zugausfällen sofort hin – dann brauchen Hunderte ein Taxi.'],
  ['Mittagsloch nutzen', '12–15 Uhr ist meist am schwächsten: Pause, tanken, Auto sauber machen. Dann bist du am Nachmittag bereit.'],
  ['Messe-Tage', 'Läuft eine Messe, sind die Hotels voll: morgens Hotel → Messe, ab 16 Uhr Messe → Hotel, Bahnhof, Flughafen. Der Reiter „Woche“ zeigt dir die Messetage.'],
  ['Funk und App tagsüber', 'In den Außenbezirken kommen tagsüber kaum Winker. Funk und Vermittlungs-App bringen hier die meisten Aufträge – immer eingeschaltet lassen.'],
  ['Regen am Tag', 'Bei Regen steigt die Nachfrage sofort, vor allem an Haltestellen, Einkaufsstraßen und Kliniken. Der Reiter „Radar“ warnt dich 2 Stunden vorher.'],
  ['Senioren freundlich behandeln', 'Ältere Fahrgäste aus Pflegeheimen und Arztpraxen rufen gern wieder den gleichen Fahrer. Geduld beim Ein- und Aussteigen zahlt sich aus.']
];

function dayTipsCard(now) {
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const d = radar.data;
  const messen = d && Array.isArray(d.messen) ? d.messen.filter(m => parseLocal(m.von) <= t0.getTime() && parseLocal(m.bis) >= t0.getTime()) : [];
  return `<section class="card">
    <h2>☀️ Tagfahrten heute</h2>
    ${dayPlanHtml(t0.getTime(), messen)}
    <details class="tips-more"><summary>Tipps für Tagfahrten (${TAG_TIPPS.length})</summary>
      <ol class="tips">${TAG_TIPPS.map(([h, t]) => `<li><b>${esc(h)}:</b> ${esc(t)}</li>`).join('')}</ol>
    </details>
  </section>`;
}

function potentialCard(now) {
  if (!HAS_UMFELD) return '';
  const me = posFresh() ? [myPos.lat, myPos.lon] : null;
  const row = (x, i) => `<tr><td>${i + 1}. ${esc(x.p.name)}</td><td>${esc(x.pot.why.join(', '))}</td>
    <td>${me && x.p.pos ? fmtDist(distM(me, x.p.pos)) : ''}</td></tr>`;
  const table = (rows, third) => `<table class="t"><tr><th>Platz</th><th>Warum</th><th>${third}</th></tr>${rows.map(row).join('')}</table>`;
  const nearList = me ? potentialRanking(now, HP.filter(p => p.pos && distM(me, p.pos) <= 3000), 5) : [];
  const all = potentialRanking(now, HP, 8);
  return `<section class="card hint">
    <h2>Geschätztes Potenzial jetzt</h2>
    <p class="muted small">Aus der Karte berechnet: Was liegt rund um den Platz (Bahnhöfe, Hotels, Kliniken, Büros, Lokale …) und wann ist dort üblicherweise Betrieb? Eine Schätzung, keine gemessenen Umsätze.</p>
    ${me ? (nearList.length ? `<h3>In deiner Nähe (bis 3 km Luftlinie)</h3>${table(nearList, 'Weg')}` : '<p class="muted">Kein passender Platz im Umkreis von 3 km.</p>')
      : '<button class="btn" data-act="geoCoach" style="margin-bottom:10px">📍 Standort abrufen – beste Plätze in meiner Nähe</button>'}
    <h3>Ganz Köln</h3>
    ${table(all, me ? 'Weg' : '')}
  </section>`;
}

/* ---------- Halteplätze: Standort, Rangliste, Verzeichnis ---------- */

// Standort verlassen: Wartezeit ohne Fahrgast merken, damit sie in der Rangliste mitzählt
function closeStand() {
  if (!S.stand) return;
  const min = Math.round((Date.now() - S.stand.since) / 60000);
  if (min >= 1) S.waits.push({ id: uid(), t: S.stand.since, place: S.stand.name, min });
  S.stand = null;
}

function standListHtml(query) {
  const q = query.trim().toLowerCase();
  const btn = (name, sub) => `<li><button type="button" class="btn pick" data-act="standSet" data-name="${esc(name)}">
      <span>${esc(name)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</button></li>`;
  if (!q) {
    const near = posFresh() ? nearby(5) : [];
    const nearHtml = near.length ? `<p class="muted small">In deiner Nähe (Luftlinie)</p>
      <ul class="list picks">${near.map(x => btn(x.p.name, `${fmtDist(x.d)} · ${x.p.lage}${hpOpenNow(x.p) ? '' : ' · jetzt nicht in Betrieb'}${x.p.note ? ' · nur ' + x.p.note : ''}`)).join('')}</ul>` : '';
    return `${nearHtml}<p class="muted small">Meine Orte – oder oben tippen, um alle ${HP.length} Halteplätze zu durchsuchen.</p>
      <ul class="list picks">${S.settings.places.map(p => btn(p, '')).join('')}</ul>`;
  }
  const seen = new Set();
  const own = S.settings.places.filter(p => p.toLowerCase().includes(q));
  own.forEach(p => seen.add(p));
  const hits = HP.filter(p => (p.name + ' ' + p.lage).toLowerCase().includes(q) && !seen.has(p.name) && seen.add(p.name)).slice(0, 30);
  if (!own.length && !hits.length) return '<p class="muted">Nichts gefunden.</p>';
  return `<ul class="list picks">${own.map(p => btn(p, 'Mein Ort')).join('')}${hits.map(p => btn(p.name, p.lage + (p.zone ? ' · Zone ' + p.zone : '') + (p.note ? ' · nur ' + p.note : ''))).join('')}</ul>`;
}

function standSheet() {
  return `<h2>Wo stehst du?</h2>
    <label class="f"><input id="standSearch" type="text" placeholder="Halteplatz oder Straße suchen" autocomplete="off"></label>
    <p class="muted small" id="standGeo">${HP.some(p => p.pos) && !posFresh() ? 'Standort wird gesucht …' : ''}</p>
    <div id="standList">${standListHtml('')}</div>
    <button type="button" class="btn ghost" data-act="sheetClose" style="margin-top:10px">Abbrechen</button>`;
}

// Je Ort: Fahrten, Umsatz, Wartezeit (auch vergebliche) und Fahrzeit – nur Fahrten mit gemessener Wartezeit
function standStats(filter) {
  const m = new Map();
  const get = k => {
    let o = m.get(k);
    if (!o) { o = { place: k, rides: 0, rev: 0, wait: 0, dur: 0 }; m.set(k, o); }
    return o;
  };
  for (const r of S.rides) {
    if (r.wait == null || !r.place || (filter && !filter(r.t))) continue;
    const o = get(r.place);
    o.rides++; o.rev += r.amount; o.wait += r.wait; o.dur += r.dur || 0;
  }
  for (const w of S.waits) {
    if (filter && !filter(w.t)) continue;
    get(w.place).wait += w.min;
  }
  return [...m.values()].map(o => Object.assign(o, {
    perHour: o.wait + o.dur > 0 ? o.rev / ((o.wait + o.dur) / 60) : 0,
    avgWait: o.rides ? o.wait / o.rides : null
  }));
}

// Gleiche Tageszeit (± 2 Stunden) und gleicher Tagestyp (Wochenende / Werktag)
function slotFilter(now) {
  const h = new Date(now).getHours();
  const weekend = t => { const d = dow(t), hr = new Date(t).getHours(); return d === 5 || d === 6 || (d === 4 && hr >= 18); };
  const wk = weekend(now);
  return t => { const diff = Math.abs(new Date(t).getHours() - h); return Math.min(diff, 24 - diff) <= 2 && weekend(t) === wk; };
}

const MIN_RIDES = 3; // ab so vielen Fahrten kommt ein Platz in die Rangliste

function standCard(now) {
  const rank = f => standStats(f).filter(o => o.rides >= MIN_RIDES).sort((a, b) => b.perHour - a.perHour);
  const slot = rank(slotFilter(now));
  const useSlot = slot.length >= 2;
  const list = useSlot ? slot : rank(null);
  const tracked = standStats(null).length;
  if (!list.length) {
    return `<section class="card">
      <h2>Umsatzstärkste Halteplätze</h2>
      <p class="muted">Noch keine Rangliste. So misst die App: Tippe unter „Heute“ auf <b>Ich stehe an einem Halteplatz</b>, dann auf <b>Fahrgast eingestiegen</b> und am Ende auf <b>Fahrt beenden</b>.</p>
      <p class="muted small">Ab ${MIN_RIDES} Fahrten erscheint ein Platz hier.${tracked ? ` Bisher ${tracked} ${tracked === 1 ? 'Platz' : 'Plätze'} mit ersten Daten.` : ''}</p>
    </section>`;
  }
  return `<section class="card hint good">
    <h2>Umsatzstärkste Halteplätze ${useSlot ? 'um diese Uhrzeit' : 'insgesamt'}</h2>
    <table class="t">
      <tr><th>Platz</th><th>Fahrten</th><th>Ø Warten</th><th>€ / Std</th></tr>
      ${list.slice(0, 10).map((o, i) => `<tr><td>${i + 1}. ${esc(o.place)}</td><td>${o.rides}</td>
        <td>${Math.round(o.avgWait)} Min</td><td><b>${eur0(o.perHour)}</b></td></tr>`).join('')}
    </table>
    <p class="muted small" style="margin-top:8px">€ / Std = Umsatz geteilt durch Wartezeit plus Fahrzeit. Auch vergebliches Warten zählt mit. Je mehr Fahrten, desto verlässlicher.</p>
  </section>`;
}

function hpMatches() {
  const q = hpQuery.trim().toLowerCase();
  const list = HP.filter(p => (!hpChan || p.ch === hpChan) &&
    (!q || (p.name + ' ' + p.lage + (p.zone ? ' zone ' + p.zone : '') + ' ' + (p.nr || '')).toLowerCase().includes(q)));
  if (hpNear && myPos) {   // nach Entfernung sortieren; Plätze ohne Kartenposition ans Ende
    const me = [myPos.lat, myPos.lon];
    const d = p => p.pos ? distM(me, p.pos) : Infinity;
    list.sort((a, b) => d(a) - d(b));
  }
  return list;
}

function hpListHtml() {
  const list = hpMatches();
  if (!list.length) return '<p class="muted">Kein Halteplatz gefunden.</p>';
  return `<ul class="list hp">${list.map(p => {
    const fav = S.settings.places.includes(p.name);
    const away = myPos && p.pos ? fmtDist(distM([myPos.lat, myPos.lon], p.pos)) + ' Luftlinie' : '';
    const meta = [away, chLabel(p.ch), p.zone ? 'Zone ' + p.zone : '', p.nr ? 'Nr. ' + p.nr : '', p.n ? p.n + ' Plätze' : '',
      p.rs ? 'Rufsäule' : '', p.hrs ? 'nur ' + p.hrs + ' Uhr' + (hpOpenNow(p) ? '' : ' (jetzt nicht in Betrieb)') : '',
      p.note ? 'nur ' + p.note : ''].filter(Boolean).join(' · ');
    const dest = encodeURIComponent(p.lage + ', ' + p.name + ', Köln');
    return `<li>
      <div class="grow"><div><b>${esc(p.name)}</b></div><div class="sub">${esc(p.lage)}</div><div class="sub">${esc(meta)}</div>
        ${p.env && envLine(p) ? `<div class="sub">Umfeld: ${esc(envLine(p))}</div>` : ''}
        ${p.envNames.length ? `<div class="sub">z. B. ${esc(p.envNames.join(', '))}</div>` : ''}</div>
      <button class="x star ${fav ? 'on' : ''}" data-act="hpFav" data-name="${esc(p.name)}"
        aria-label="${fav ? 'Aus meinen Orten entfernen' : 'Zu meinen Orten hinzufügen'}">${fav ? '★' : '☆'}</button>
      <a class="btn route" href="https://www.google.com/maps/dir/?api=1&amp;destination=${dest}" target="_blank" rel="noopener">Route</a>
    </li>`;
  }).join('')}</ul>`;
}

function hpInfoText() {
  const n = hpMatches().length;
  return n + (n === 1 ? ' Halteplatz' : ' Halteplätze') + (hpChan === 5 ? ' · Sonderplätze (Bahnhof, Flughafen, Messe, Veranstaltungen)'
    : hpChan ? ' · Kanal ' + hpChan + ': ' + CHANNELS[hpChan] : '');
}

function updateHp() {
  const list = $('#hpList');
  if (!list) return;
  list.innerHTML = hpListHtml();
  $('#hpInfo').textContent = hpInfoText();
}

/* ---------- Karte: Stände, Veranstaltungen, eigener Standort ---------- */

// Kartenbaustein Leaflet (vendor/leaflet) wird erst geladen, wenn die Karte zum ersten Mal geöffnet wird.
// Kartenbilder: OpenStreetMap (Namensnennung Pflicht).
let placesMode = 'karte';   // 'karte' oder 'liste'
let mapState = { map: null, watch: null, me: null, meCircle: null, followed: false };
let leafletLoading = null;

function loadLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletLoading) return leafletLoading;
  leafletLoading = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'vendor/leaflet/leaflet.js';
    s.onload = () => resolve();
    s.onerror = () => { leafletLoading = null; reject(new Error('Karte konnte nicht geladen werden')); };
    document.head.appendChild(s);
  });
  return leafletLoading;
}

function destroyMap() {
  if (mapState.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(mapState.watch);
  if (mapState.map) mapState.map.remove();
  mapState = { map: null, watch: null, me: null, meCircle: null, followed: false };
}

// Heutige große Veranstaltungen (laufend oder noch kommend) und laufende Messen
function mapEvents(now) {
  const d = radar.data;
  if (!d) return [];
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const out = [];
  for (const e of d.veranstaltungen || []) {
    if (e.abgesagt || e.lat == null || e.groesse === 'M') continue;
    const start = parseLocal(e.beginn), end = start + (e.dauer || 165) * 60000;
    if (end < now - 30 * 60000 || start > t0.getTime() + 864e5 + 3 * 36e5) continue;   // heute bis 3 Uhr nachts
    out.push({ lat: e.lat, lon: e.lon, titel: e.titel, ort: e.ort, art: e.art, start, end, groesse: e.groesse || 'XL' });
  }
  for (const m of d.messen || []) {
    if (m.lat == null || parseLocal(m.von) > now || parseLocal(m.bis) + 864e5 < now) continue;
    out.push({ lat: m.lat, lon: m.lon, titel: 'Messe ' + m.titel, ort: 'Koelnmesse', messe: true });
  }
  out.push(...wmMapEvents(now));
  return out;
}

// Karte: die 5 besten Stände gerade, über die Stadt verteilt (Nr. 1–5)
// Stadtmitte (Dom/Neumarkt) – Startausschnitt bleibt im Stadtgebiet
const MAP_CITY = [50.938, 6.96];

function mapTop(now) {
  return diverse(potentialRanking(now, HP, 40), 5).map((x, i) => ({ p: x.p, rank: i + 1, why: x.pot.why.join(', ') }));
}

// Punkte: normal klein und grau, Meine Orte gelb, Sonderplätze orange, „nur bei Veranstaltung“ dunkel
const MAP_DOT = { std: { c: '#e6eaef', r: 1 }, mine: { c: '#ffcc00', r: 1.2 }, sonder: { c: '#ff9f43', r: 1.1 }, note: { c: '#7d8796', r: 0.85 } };
const mapDotKind = (p, mine) => p.note ? 'note' : mine.has(p.name) ? 'mine' : p.ch === 5 ? 'sonder' : 'std';

// Schild für eine Veranstaltung: Farbe wie im Radar, Uhrzeit = wann die Leute rauskommen
const EV_ICON = { fb: '⚽', ar: '🎤', ko: '🎵', me: '🏢', wm: '🎄' };
function evMapLabel(e, now) {
  const c = evColor(e);
  if (e.messe) {
    const h = new Date(now).getHours();
    return { c, hotNow: h >= 16 && h < 19 && dow(now) !== 6, html: `<i>${EV_ICON[c]}</i><b>Messe 16–19</b>` };
  }
  return { c, hotNow: now >= e.end - 20 * 60000 && now <= e.end + 40 * 60000, html: `<i>${EV_ICON[c]}</i><b>${hhmm(e.end)}</b>` };
}

// Liste unter der Karte; Antippen zeigt den Platz auf der Karte
function mapTopListHtml(top) {
  if (!top.length) return '';
  const me = posFresh() ? [myPos.lat, myPos.lon] : null;
  const mb = myBestNow(Date.now()), mbp = mb && HP.find(q => q.name === mb.place && q.pos);
  return `<section class="card topnow"><h2>🔥 Jetzt am besten</h2><ul class="list">${mb ? myBestRow(mb, mbp) : ''}${top.map(x => `<li class="tp">
    <button type="button" class="toprow" data-act="mapGo" data-name="${esc(x.p.name)}"><span class="rank hot">${x.rank}</span>
      <span class="grow"><b>${esc(x.p.name)}</b><span class="sub">${esc(x.why)}${me ? ' · ' + fmtDist(distM(me, x.p.pos)) + ' von dir' : ''}</span></span>
      <span class="more">Zeigen ›</span></button></li>`).join('')}</ul></section>`;
}

function mapLegendHtml(ev) {
  return `<b class="lg-rk">1</b> jetzt am besten${ev ? ' · Schild mit Uhrzeit = Ende' : ''} · <i class="lg-d" style="--c:#ffcc00"></i> Meine Orte · <i class="lg-d" style="--c:#ff9f43"></i> Sonderplatz · <i class="lg-d" style="--c:#e6eaef"></i> Halteplatz (Namen beim Hineinzoomen)`;
}

// Wichtigkeit eines Schilds: groß vor klein, Weihnachtsmarkt einzeln zuletzt
const evPrio = e => e.art === 'Weihnachtsmarkt' ? 1 : e.groesse === 'XL' || e.messe ? 3 : 2;

// Alle Weihnachtsmärkte als EIN Schild, solange nicht hineingezoomt ist
function wmGroup(now) {
  const wm = wmToday(now).filter(x => now <= x.close + 40 * 60000);
  if (wm.length < 2) return null;
  const first = wm[0].close, last = wm[wm.length - 1].close;
  const lat = wm.reduce((a, x) => a + x.m.pos[0], 0) / wm.length, lon = wm.reduce((a, x) => a + x.m.pos[1], 0) / wm.length;
  return { pos: [lat, lon], hotNow: now >= first - 20 * 60000 && now <= last + 40 * 60000,
    html: `<i>🎄</i><b>${wm.length} Märkte ${first === last ? hhmm(first) : hhmm(first) + '–' + hhmm(last)}</b>`,
    popup: `<div class="pop"><b>🎄 Weihnachtsmärkte heute</b>${wm.map(x => `<div class="sub">${hhmm(x.close)} ${esc(x.m.kurz)} – Platz ${esc(x.m.stand)}</div>`).join('')}
      <div class="sub">Am besten 20 Min vor Schluss am Platz sein. Hineinzoomen zeigt jeden Markt einzeln.</div></div>` };
}

// Schilder, die sich überdecken, werden klein (nur Symbol). Nummern und „jetzt“-Schilder haben Vorrang.
function mapDeclutter(root) {
  if (!root) return;
  const boxes = [];
  const hit = r => boxes.some(b => r.left < b.right + 2 && r.right > b.left - 2 && r.top < b.bottom + 2 && r.bottom > b.top - 2);
  root.querySelectorAll('.rkicon span').forEach(el => { if (el.offsetParent !== null) boxes.push(el.getBoundingClientRect()); });
  const evs = [...root.querySelectorAll('.evl')].filter(el => !el.hidden && el.offsetParent !== null);
  evs.sort((a, b) => (b.classList.contains('now') - a.classList.contains('now')) || (Number(b.dataset.p || 0) - Number(a.dataset.p || 0)));
  for (const el of evs) {
    el.classList.remove('mini');
    let r = el.getBoundingClientRect();
    if (hit(r)) { el.classList.add('mini'); r = el.getBoundingClientRect(); }
    boxes.push(r);
  }
}

function standPopup(p, hot) {
  const me = posFresh() ? [myPos.lat, myPos.lon] : null;
  const shift = !!activeShift();
  return `<div class="pop"><b>${esc(p.name)}</b>${hot ? ` <span class="hot">🔥 Nr. ${hot.rank} jetzt</span>` : ''}
    <div class="sub">${esc(p.lage)}</div>
    ${hot && hot.why ? `<div class="sub">Warum jetzt: ${esc(hot.why)}</div>` : ''}
    <div class="sub">${esc([chLabel(p.ch), p.zone ? 'Zone ' + p.zone : '', p.n ? p.n + ' Plätze' : '',
      p.note ? 'nur ' + p.note : '', p.hrs ? 'nur ' + p.hrs + ' Uhr' : '', me ? fmtDist(distM(me, p.pos)) + ' von dir' : ''].filter(Boolean).join(' · '))}</div>
    ${p.env && envLine(p, 4) ? `<div class="sub">Umfeld: ${esc(envLine(p, 4))}</div>` : ''}
    ${myStandLine(p.name, Date.now())}
    <div class="popbtns">
      <a class="btn route" href="${mapsDir(p.pos[0], p.pos[1])}" target="_blank" rel="noopener">Route</a>
      ${shift ? `<button type="button" class="btn route" data-act="mapStand" data-name="${esc(p.name)}">Ich stehe hier</button>` : ''}
    </div></div>`;
}

function eventPopup(e) {
  const near = standsNear(e.lat, e.lon, 3);
  return `<div class="pop"><b>${esc(e.titel)}</b>
    <div class="sub">${esc(e.ort)}${e.start ? ` · ${hhmm(e.start)}–ca. ${hhmm(e.end)}` : ' · Anreise 7–10, Schluss 16–19 Uhr'}</div>
    ${e.end ? `<div class="sub">Am besten ab <b>${hhmm(e.end - 20 * 60000)}</b> in der Nähe sein</div>` : ''}
    <div class="sub">Nächste Stände: ${near.map(x => `${esc(x.p.name)} ${fmtDist(x.d)}`).join(' · ')}</div>
    <div class="popbtns"><a class="btn route" href="${mapsDir(near[0].p.pos[0], near[0].p.pos[1])}" target="_blank" rel="noopener">Route zu ${esc(near[0].p.name)}</a></div></div>`;
}

async function initMap() {
  const el = $('#map');
  if (!el) return;
  try { await loadLeaflet(); } catch (e) { el.innerHTML = `<p class="bad" style="padding:12px">${esc(e.message)}. Bitte Internet prüfen.</p>`; return; }
  if (!$('#map') || tab !== 'plaetze' || placesMode !== 'karte') return;   // inzwischen weggewechselt
  destroyMap();
  const L = window.L;
  const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true }).setView([50.938, 6.96], 12);
  mapState.map = map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-Mitwirkende',
    className: 'tiles-calm'
  }).addTo(map);

  mapState.stauLayer = L.layerGroup();
  if (stauOn) { drawStau(); loadStau(false).then(updateStau); }

  const now = Date.now();
  const top = mapTop(now);
  const topBy = new Map(top.map(x => [x.p.name, x]));
  const mine = new Set(S.settings.places);
  // Normale Stände grau und erst beim Hineinzoomen; Meine Orte und Sonderplätze immer; die 5 besten als rote Nummern
  const dotSize = z => z <= 11 ? 3.5 : z === 12 ? 5 : z === 13 ? 6 : z === 14 ? 7.5 : 9;
  const dots = [];
  const stdLayer = L.layerGroup(), wmOne = L.layerGroup(), wmAll = L.layerGroup();
  mapState.mk = {};
  for (const p of HP) {
    if (!p.pos || topBy.has(p.name)) continue;
    const kind = mapDotKind(p, mine), st = MAP_DOT[kind];
    const m = L.circleMarker(p.pos, { radius: st.r * dotSize(12), color: '#0b0d10', weight: 2, fillColor: st.c, fillOpacity: 1 })
      .bindPopup(() => standPopup(p, null), { maxWidth: 280 })
      .bindTooltip(p.name, { permanent: true, direction: 'right', offset: [8, 0], className: 'hplab' });
    if (kind === 'std') stdLayer.addLayer(m); else m.addTo(map);
    dots.push([m, st.r]);
    mapState.mk[p.name] = m;
  }
  for (const x of top) {
    mapState.mk[x.p.name] = L.marker(x.p.pos, { icon: L.divIcon({ className: 'rkicon', html: `<span>${x.rank}</span>`, iconSize: [26, 26] }), zIndexOffset: 1000 })
      .bindPopup(() => standPopup(x.p, x), { maxWidth: 280 }).addTo(map);
  }
  // Veranstaltungen, Messen und Weihnachtsmärkte: farbiges Schild mit der Endzeit
  const evIcon = (html, c, hot, p) => L.divIcon({ className: 'evlab', html: `<span class="evl c-${c}${hot ? ' now' : ''}" data-p="${p}">${html}</span>`, iconSize: [0, 0] });
  for (const e of mapEvents(now)) {
    const lb = evMapLabel(e, now);
    const mk = L.marker([e.lat, e.lon], { icon: evIcon(lb.html, lb.c, lb.hotNow, evPrio(e)), zIndexOffset: lb.hotNow ? 800 : 500 })
      .bindPopup(() => eventPopup(e), { maxWidth: 280 });
    if (e.art === 'Weihnachtsmarkt') wmOne.addLayer(mk); else mk.addTo(map);
  }
  const g = wmGroup(now);
  if (g) wmAll.addLayer(L.marker(g.pos, { icon: evIcon(g.html, 'wm', g.hotNow, 2), zIndexOffset: g.hotNow ? 800 : 500 }).bindPopup(() => g.popup, { maxWidth: 280 }));
  const box = $('#map');
  const layers = () => {
    const z = map.getZoom();
    if (g && z < 15) { map.removeLayer(wmOne); map.addLayer(wmAll); } else { map.removeLayer(wmAll); map.addLayer(wmOne); }
    if (z <= 11) map.removeLayer(stdLayer); else map.addLayer(stdLayer);
    box.classList.toggle('names', z >= 15);
    const f = dotSize(z); dots.forEach(([m, r]) => m.setRadius(r * f));
    setTimeout(() => mapDeclutter(box), 0);
  };
  map.on('zoomend', layers);
  map.on('moveend', () => mapDeclutter(box));
  // Start: alles Wichtige im Bild (Top 5 und Veranstaltungen im Stadtgebiet)
  const focus = [...top.map(x => x.p.pos), ...mapEvents(now).map(e => [e.lat, e.lon])].filter(ll => distM(MAP_CITY, ll) < 7500);
  if (focus.length > 1) { map.fitBounds(focus, { padding: [36, 36], maxZoom: 13 }); if (map.getZoom() < 12) map.setView(MAP_CITY, 12); }
  layers();
  if (route.onMap) drawRoute(true);

  // Eigener Standort: blauer Punkt, folgt dir, solange die Karte offen ist
  const showMe = pos => {
    if (!mapState.map) return;
    const ll = [pos.lat, pos.lon];
    if (!mapState.me) {
      mapState.meCircle = L.circle(ll, { radius: pos.acc || 30, color: '#4da3ff', weight: 1, fillOpacity: 0.12 }).addTo(map);
      mapState.me = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2f80ed', fillOpacity: 1 }).addTo(map);
    } else { mapState.me.setLatLng(ll); mapState.meCircle.setLatLng(ll).setRadius(pos.acc || 30); }
    if (!mapState.followed) { map.setView(ll, 15); mapState.followed = true; }
  };
  if (posFresh()) showMe(myPos);
  if (navigator.geolocation) {
    mapState.watch = navigator.geolocation.watchPosition(p => {
      myPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
      showMe(myPos);
    }, () => {}, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
  }
  setTimeout(() => map.invalidateSize(), 50);
}

function viewMap() {
  const now = Date.now();
  const ev = mapEvents(now).length;
  return `<div class="mapwrap"><div id="map" class="map"></div>
      <button type="button" class="mapfab" data-act="mapMe" aria-label="Mein Standort">📍</button>
      <button type="button" class="mapfab stau${stauOn ? ' on' : ''}" data-act="stauToggle" aria-label="Stauradar ein oder aus">🚦</button></div>
    ${route.onMap && route.tt && route.to ? `<p class="rt-chip" id="rtChip">🏁 <b>${esc(route.to.label.split(',')[0])}</b> · ${Math.round(route.min)} Min · ${routeHead(route.tt)[1]}
      <button type="button" class="linkbtn" data-act="routeMapOff">Strecke ausblenden</button></p>` : ''}
    <div id="stauBox">${stauOn ? stauCard(now, 'map') : ''}</div>
    <p class="muted small maplegend">${mapLegendHtml(ev)}</p>
    ${mapTopListHtml(mapTop(now))}`;
}

function viewPlaces() {
  if (!HP.length) return '<section class="card"><p class="muted">Die Halteplatzliste ist auf diesem Gerät nicht geladen.</p></section>';
  const seg = `<div class="seg">${[['karte', '🗺️ Karte'], ['liste', '📋 Liste']].map(([k, l]) =>
    `<label class="chip"><input type="radio" name="placesMode" value="${k}" ${placesMode === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
  if (placesMode === 'karte') return seg + viewMap();
  return seg + viewPlacesList();
}

function viewPlacesList() {
  const geoBtn = HP.some(p => p.pos)
    ? `<button class="btn ${hpNear ? 'primary' : ''}" data-act="hpNear" style="margin-bottom:12px">📍 ${hpNear ? 'Sortiert nach Entfernung – tippen zum Ausschalten' : 'Plätze in meiner Nähe'}</button>` : '';
  return `${geoBtn}<label class="f"><input id="hpSearch" type="text" placeholder="Halteplatz, Straße oder Zone suchen" value="${esc(hpQuery)}" autocomplete="off"></label>
    <div class="chips">${[0, 1, 2, 3, 4, 5].map(c => `<label class="chip"><input type="radio" name="hpChan" value="${c}" ${hpChan === c ? 'checked' : ''}><span>${c === 5 ? 'Sonder' : c ? 'Kanal ' + c : 'Alle'}</span></label>`).join('')}</div>
    <p class="muted small" id="hpInfo">${esc(hpInfoText())}</p>
    <section class="card" id="hpList">${hpListHtml()}</section>
    <p class="muted small">Halteplatzliste TAXI RUF Köln, Stand Januar 2023. Sonderplätze (Hauptbahnhof, Flughafen, Messe, Veranstaltungsorte) stammen aus der Liste der Stadt Köln, Stand 2019. Mit ☆ kommt ein Platz in „Meine Orte“ und ist dann mit einem Tipp wählbar. „Route“ öffnet Google Maps.</p>
    <p class="muted small">Entfernungen sind Luftlinie und die Kartenpositionen ungefähr (aus OpenStreetMap) – der Rhein kann dazwischen liegen. Dein Standort bleibt auf dem Handy.</p>`;
}

/* ---------- Live-Radar: Veranstaltungen, Messen, Regen ---------- */

// radar.json wird einmal täglich von radar/aktualisieren.mjs aus den offiziellen Seiten erzeugt
// (LANXESS arena, Koelnmesse). Der Regen kommt live von Open-Meteo.
let radar = { data: null, loadedAt: 0, rain: null, rainAt: 0 };

async function loadRadar(force) {
  if (!force && radar.data && Date.now() - radar.loadedAt < 3 * 36e5) return;
  try {
    const res = await fetch('radar.json', { cache: 'no-cache' });
    if (res.ok) { radar.data = await res.json(); radar.loadedAt = Date.now(); }
  } catch (e) { /* offline: alte Daten behalten (der Service Worker liefert die letzte Fassung) */ }
}

async function loadRain() {
  if (radar.rain && Date.now() - radar.rainAt < 10 * 60000) return;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=50.94&longitude=6.96&minutely_15=precipitation&forecast_minutely_15=9&past_minutely_15=1&timezone=Europe%2FBerlin', { signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) return;
    const m = (await res.json()).minutely_15;
    if (!m) return;
    radar.rain = m.time.map((t, i) => ({ t: new Date(t).getTime(), mm: m.precipitation[i] || 0 }));
    radar.rainAt = Date.now();
  } catch (e) { /* ohne Netz kein Regen-Hinweis */ }
}

// ---- Bahn: Ausfälle und Verspätungen an Hauptbahnhof und Messe/Deutz ----
// Quelle: DBF (dbf.finalrewind.org), ein freier Abfahrtsmonitor auf Basis der Bahn-Echtzeitdaten (IRIS).
// Abruf nur, solange die App offen ist, höchstens alle 4 Minuten.
const BAHN_STATIONEN = [{ name: 'Köln Hbf', stand: 'Hauptbahnhof' }, { name: 'Köln Messe/Deutz', stand: 'Deutz Bhf' }];
radar.bahn = null; radar.bahnAt = 0;

async function loadBahn() {
  if (radar.bahn && Date.now() - radar.bahnAt < 4 * 60000) return;
  const out = [];
  for (const st of BAHN_STATIONEN) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      const res = await fetch(`https://dbf.finalrewind.org/${encodeURIComponent(st.name)}.json?mode=json&limit=150`, { signal: ctl.signal });
      clearTimeout(timer);
      if (res.ok) out.push({ st, trains: (await res.json()).departures || [] });
    } catch (e) { /* ohne Netz oder Dienst nicht erreichbar: Bahn-Hinweise fallen weg */ }
  }
  if (out.length) { radar.bahn = out; radar.bahnAt = Date.now(); }
}

// „HH:MM“ aus der Bahn-Anzeige in eine Uhrzeit um jetzt herum umrechnen (auch über Mitternacht)
function hmNear(hm, now) {
  if (!hm) return null;
  const [h, m] = hm.split(':').map(Number);
  const d = new Date(now); d.setHours(h, m, 0, 0);
  let t = d.getTime();
  if (t < now - 12 * 36e5) t += 864e5; else if (t > now + 12 * 36e5) t -= 864e5;
  return t;
}

const FERN = /^(ICE|IC|EC|ECE|FLX|NJ|RJ|RJX|TGV|THA|EST|EN|ES)\b/;

function bahnItems(now = Date.now()) {
  const items = [];
  if (!radar.bahn || Date.now() - radar.bahnAt > 30 * 60000) return items;   // zu alt: lieber nichts zeigen
  const h = new Date(now).getHours();
  const spaet = h >= 21 || h < 2;
  for (const { st, trains } of radar.bahn) {
    const list = trains.map(x => {
      const arr = hmNear(x.scheduledArrival, now), dep = hmNear(x.scheduledDeparture, now);
      const name = (x.train || '').replace(/^S S/, 'S').replace(/\s+/g, ' ').trim();
      const fern = (x.trainClasses || []).includes('F') || FERN.test(name);
      const route = x.route || [];
      return { x, arr, dep, t: arr || dep, name, fern, delay: Math.max(x.delayArrival || 0, x.delayDeparture || 0),
        from: route.length ? route[0].name : '', dest: x.destination || '' };
    }).filter(y => y.t && y.t >= now - 15 * 60000 && y.t <= now + 90 * 60000);
    const label = y => `${y.name} ${hhmm(y.t)} ${y.dep && y.dest && y.dest !== st.name ? 'nach ' + y.dest : y.from ? 'aus ' + y.from : ''}`.trim();

    // 1. Ausfälle
    const weg = list.filter(y => y.x.isCancelled);
    const fernWeg = weg.filter(y => y.fern);
    if (weg.length >= 3 || fernWeg.length >= 1) {
      const top = (fernWeg.length ? fernWeg : weg).slice(0, 3).map(label).join(' · ');
      items.push({ prio: (fernWeg.length && spaet) || weg.length >= 5 ? 3 : 2, icon: '🚆',
        text: `${st.name}: ${weg.length} ${weg.length === 1 ? 'Zug fällt' : 'Züge fallen'} aus`,
        sub: `${top} – gestrandete Reisende brauchen ein Taxi. Halteplatz ${st.stand}`, stand: st.stand });
    }
    // 2. Späte, stark verspätete Fernzüge: danach fahren kaum noch Bahnen
    if (spaet) {
      const lateArr = list.filter(y => y.fern && y.arr && !y.x.isCancelled && y.delay >= 20)
        .map(y => Object.assign(y, { real: y.arr + y.delay * 60000 }))
        .filter(y => y.real >= now - 5 * 60000 && y.real <= now + 75 * 60000)
        .sort((a, b) => a.real - b.real).slice(0, 2);
      for (const y of lateArr) {
        items.push({ prio: 2, icon: '🕐', text: `${y.name}${y.from ? ' aus ' + y.from : ''} kommt ca. ${hhmm(y.real)} an (+${y.delay} Min)`,
          sub: `Spät und verspätet – viele Reisende brauchen ein Taxi. Halteplatz ${st.stand}`, stand: st.stand });
      }
    }
    // 3. Gemeldete Großstörungen (Streik, Stellwerk, Sperrung) bei mehreren Zügen
    const stoer = list.filter(y => (y.x.messages && [...(y.x.messages.delay || []), ...(y.x.messages.qos || [])]
      .some(m => /streik|stellwerk|sperrung|notarzt|polizeieinsatz|unwetter|oberleitung/i.test(m.text || '')) && (y.delay >= 15 || y.x.isCancelled)));
    if (stoer.length >= 3) {
      const grund = ((stoer[0].x.messages.delay || []).concat(stoer[0].x.messages.qos || []).find(m => /streik|stellwerk|sperrung|notarzt|polizeieinsatz|unwetter|oberleitung/i.test(m.text || '')) || {}).text || 'Störung';
      items.push({ prio: 3, icon: '⚠️', text: `${st.name}: Bahn-Störung (${grund})`,
        sub: `${stoer.length} Züge betroffen – jetzt zum Halteplatz ${st.stand}`, stand: st.stand });
    }
  }
  return items;
}

// Beides holen und danach die Ansicht auffrischen (ohne ein offenes Formular zu stören)
function refreshRadar(force) {
  // Verkehrsdaten nur holen, wenn du sie gerade ansiehst
  const wantStau = tab === 'radar' || tab === 'heute' || (stauOn && tab === 'plaetze');
  Promise.all([loadRadar(force), loadRain(), loadBahn(), wantStau ? loadStau(force).catch(() => {}) : null]).then(() => {
    if (tab === 'plaetze' && placesMode === 'karte' && !sheetOpen()) updateStau();
    if (['heute', 'coach', 'radar'].includes(tab) && !sheetOpen()) render();
  });
}

const parseLocal = s => { const [d, t = '00:00'] = s.split('T'); const [y, mo, da] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return new Date(y, mo - 1, da, h, mi).getTime(); };
const dm = t => { const d = new Date(t); return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.'; };
const sameDay = (a, b) => dayKey(a) === dayKey(b);

// Liste der aktuellen Hinweise, wichtigste zuerst. prio: 3 = jetzt hinfahren, 2 = bald, 1 = Info
function radarItems(now = Date.now()) {
  const items = [];
  const d = radar.data;
  if (d && Array.isArray(d.veranstaltungen)) {
    for (const e of d.veranstaltungen) {
      // Im Radar nur die großen Ereignisse; die mittleren stehen im Reiter „Woche“
      if (e.abgesagt || (e.groesse && e.groesse === 'M')) continue;
      const start = parseLocal(e.beginn), end = start + (e.dauer || 165) * 60000;
      const label = `${e.titel} (${e.ort})`;
      const ev = { start, end, titel: e.titel, ort: e.ort, stand: e.stand, groesse: e.groesse, art: e.art };
      if (now >= end - 20 * 60000 && now <= end + 40 * 60000) {
        items.push({ ev, kind: 'raus', prio: 3, icon: '🔥', text: `Jetzt hin: ${label} endet ca. ${hhmm(end)}`, sub: `Halteplatz ${e.stand}` + (e.stand === 'Lanxess Arena' ? ' – oder Deutz Bhf als Ausweich' : ''), stand: e.stand });
      } else if (now >= start && now < end - 20 * 60000) {
        items.push({ ev, kind: 'laeuft', prio: 2, icon: '🎤', text: `${label} läuft – Ende ca. ${hhmm(end)}`, sub: `Ab ${hhmm(end - 20 * 60000)} am Platz ${e.stand} sein`, stand: e.stand });
      } else if (now >= start - 2 * 36e5 && now < start) {
        items.push({ ev, kind: 'anreise', prio: 2, icon: '🎟️', text: `${label} beginnt ${hhmm(start)}`, sub: 'Anreise läuft: Fahrten vom Hauptbahnhof und aus Hotels dorthin' });
      } else if (start > now && sameDay(start, now)) {
        items.push({ ev, prio: 1, icon: '📅', text: `Heute: ${label}`, sub: `Beginn ${hhmm(start)}, Ende ca. ${hhmm(end)}` });
      } else if (start > now && sameDay(start, now + 864e5)) {
        items.push({ ev, prio: 0, icon: '📅', text: `Morgen: ${label}`, sub: `Beginn ${hhmm(start)}, Ende ca. ${hhmm(end)}` });
      }
    }
  }
  items.push(...wmRadarItems(now));
  if (d && Array.isArray(d.messen)) {
    const h = new Date(now).getHours(), wd = dow(now);
    for (const m of d.messen) {
      const von = parseLocal(m.von), bis = parseLocal(m.bis) + 864e5;
      if (now >= von && now < bis) {
        if (h >= 7 && h < 10) items.push({ prio: 2, icon: '🏢', text: `Messe ${m.titel}: Anreise`, sub: 'Hotels, Hauptbahnhof und Flughafen → Messe. Gute Zeit für lange Fahrten.' });
        else if (h >= 16 && h < 19 && wd !== 6) items.push({ prio: 3, icon: '🏢', text: `Messe ${m.titel}: Schluss`, sub: 'Jetzt an Messe Nord oder Messe Süd stehen – Fahrten zu Hotels, Bahnhof und Flughafen', stand: 'Messe Nord' });
        else items.push({ prio: 1, icon: '🏢', text: `Messe ${m.titel} läuft bis ${dm(bis - 864e5)}`, sub: 'Viele Messegäste in den Hotels: morgens Anreise, nachmittags 16–19 Uhr Schluss' });
      } else if (von > now && von - now < 3 * 864e5) {
        items.push({ prio: 0, icon: '🏢', text: `Ab ${DAYS_LONG[dow(von)]}: Messe ${m.titel}`, sub: 'Mehr Flughafen- und Hotelfahrten' });
      }
    }
  }
  if (radar.rain && radar.rain.length) {
    const nowRain = radar.rain.filter(r => r.t <= now).slice(-1)[0];
    const next = radar.rain.find(r => r.t > now && r.t - now <= 2 * 36e5 && r.mm >= 0.2);
    if (nowRain && nowRain.mm >= 0.2) items.push({ prio: 2, icon: '🌧️', text: 'Es regnet', sub: 'Mehr Fahrgäste – Innenstadt, Bahnhöfe und Haltestellen' });
    else if (next) items.push({ prio: 2, icon: '🌦️', text: `Regen ab ca. ${hhmm(next.t)}`, sub: 'Dann wird es in der Innenstadt voll – rechtzeitig dort sein' });
  }
  items.push(...bahnItems(now));
  return items.sort((a, b) => b.prio - a.prio);
}

// Schmaler Hinweis oben auf „Heute“ – nur wenn es wirklich brennt; Antippen öffnet den Reiter „Radar“
function radarBanner(now = Date.now()) {
  const hot = radarItems(now).filter(x => x.prio >= 3);
  if (!hot.length) return '';
  return `<button type="button" class="card radar hot banner" data-act="goRadar">
    <span class="ico">${hot[0].icon}</span>
    <span class="grow"><b>${esc(hot[0].text)}</b>${hot.length > 1 ? `<span class="sub"> + ${hot.length - 1} weitere</span>` : ''}</span>
    <span class="more">Radar ›</span></button>`;
}

/* ---------- „Jetzt“-Karte und Schichtplan ---------- */

const hpByName = name => HP.find(p => p.pos && p.name === name) || null;

// Der beste Platz für eine Uhrzeit: erst deine eigenen Zahlen, sonst die Schätzung aus der Umgebung
function bestAt(t) {
  const mb = myBestNow(t);
  const tops = HAS_UMFELD ? diverse(potentialRanking(t, HP, 40), 3) : [];
  if (mb) {
    const alt = tops.find(x => x.p.name !== mb.place);
    return { place: mb.place, alt: alt ? alt.p.name : '', icon: '⭐', own: true, text: `Dein bester Platz um diese Zeit: ${eur0(mb.perHour)} pro Stunde`, sub: `aus ${mb.rides} eigenen Fahrten` };
  }
  if (tops[0]) return { place: tops[0].p.name, alt: tops[1] ? tops[1].p.name : '', icon: '📍', own: false, text: `Viel los um diese Zeit: ${tops[0].pot.why.join(', ')}`, sub: 'Schätzung aus der Umgebung des Platzes' };
  return null;
}

// Das Wichtigste für die nächste halbe Stunde: Wohin jetzt?
function jetztPick(now) {
  const items = radarItems(now);
  const hot = items.find(x => x.prio >= 3 && x.stand);
  if (hot) return { lvl: 'hot', label: 'Jetzt hinfahren', place: hot.stand, why: hot.text, sub: hot.sub, icon: hot.icon };
  const soon = items.find(x => x.prio === 2 && x.stand && (!x.ev || x.ev.end - 20 * 60000 - now <= 45 * 60000));
  if (soon) {
    const at = soon.ev ? soon.ev.end - 20 * 60000 : 0;
    return { lvl: 'soon', label: at > now ? `Um ${hhmm(at)} dort sein` : 'Gleich wichtig', place: soon.stand, why: soon.text, sub: soon.sub, icon: soon.icon };
  }
  const b = bestAt(now);
  return b ? { lvl: 'tip', label: 'Tipp für jetzt', place: b.place, why: b.text, sub: b.sub, icon: b.icon } : null;
}

// Große Karte oben auf „Heute“ – mit einem Blick lesbar
function jetztCard(now) {
  const j = jetztPick(now);
  if (!j) return radarBanner(now);
  const p = hpByName(j.place);
  const more = radarItems(now).filter(x => x.prio >= 2).length;
  // Echte Fahrzeit dorthin, wenn die App weiß, wo du stehst
  let etaLine = '';
  const from = myFrom();
  if (p && from && !S.trip && distM(from, p.pos) > 250) {
    const e = etaGet(from, p.pos);
    if (e) etaLine = `<div class="j-eta${etaSlow(e) ? ' slow' : ''}">🚗 ${esc(etaText(e))}${e.delay < 2 ? ' – der Weg ist frei' : ''}</div>`;
    else if (e === undefined) etaLoad(from, p.pos).then(v => { if (v && tab === 'heute' && !sheetOpen()) render(); });
  }
  return `<section class="card jetzt ${j.lvl}">
    <div class="j-label">${j.icon} ${esc(j.label)}</div>
    <div class="j-place">${esc(j.place)}</div>
    <div class="j-why">${esc(j.why)}</div>
    ${j.sub ? `<div class="sub">${esc(j.sub)}</div>` : ''}
    ${etaLine}
    <div class="row j-btns">
      ${p ? `<a class="btn primary" href="${mapsDir(p.pos[0], p.pos[1])}" target="_blank" rel="noopener">🧭 Hinfahren</a>` : ''}
      <button type="button" class="btn" data-act="goRadar">Radar${more > 1 ? ` (${more})` : ''} ›</button>
    </div>
  </section>`;
}

// Schichtplan: Wo solltest du in den nächsten Stunden wann sein?
function planStops(now, until) {
  const stops = [];
  const d = radar.data;
  const late = 40 * 60000, early = 20 * 60000;
  for (const e of (d && d.veranstaltungen) || []) {
    if (e.abgesagt || e.groesse === 'M') continue;
    const end = parseLocal(e.beginn) + (e.dauer || 165) * 60000;
    if (end + late <= now || end - early >= until) continue;
    stops.push({ t: end - early, until: end + late, place: e.stand, c: evColor(e), icon: e.groesse === 'XL' ? '🔥' : '🎤',
      text: `${e.titel} (${e.ort}) endet ca. ${hhmm(end)}` });
  }
  // Weihnachtsmärkte: je Schlusszeit ein Halt
  const byClose = {};
  for (const x of wmToday(now)) {
    if (x.close + late > now && x.close - early < until) (byClose[x.close] = byClose[x.close] || []).push(x.m);
  }
  for (const [k, ms] of Object.entries(byClose)) {
    const close = +k;
    stops.push({ t: close - early, until: close + late, place: ms[0].stand, c: 'wm', icon: '🎄',
      text: (ms.length > 2 ? `${ms.length} Weihnachtsmärkte schließen ${hhmm(close)}` : `Weihnachtsmarkt ${ms.map(m => m.kurz).join(' und ')} schließt ${hhmm(close)}`)
        + (ms.length > 1 ? `. Auch gut: ${ms.slice(1, 3).map(m => m.stand).join(', ')}` : '') });
  }
  // Messe-Schluss 16–19 Uhr (sonntags nicht)
  if (dow(now) !== 6) {
    const s16 = new Date(now); s16.setHours(16, 0, 0, 0);
    const a = s16.getTime(), b = a + 3 * 36e5;
    for (const m of (d && d.messen) || []) {
      if (now >= parseLocal(m.von) && now < parseLocal(m.bis) + 864e5 && b > now && a < until) {
        stops.push({ t: a, until: b, place: 'Messe Nord', c: 'me', icon: '🏢', text: `Messe ${m.titel}: Schluss 16–19 Uhr` });
      }
    }
  }
  stops.sort((x, y) => x.t - y.t);

  // Lücken ab 45 Minuten füllen: bester Platz für diese Zeit. Geteilt wird dort, wo sich die Tageszeit ändert.
  const out = [];
  const CUTS = [4, 9, 12, 16, 20];
  const nextCut = t => { const x = new Date(t); const n = CUTS.find(c => c > x.getHours()); x.setHours(n === undefined ? 24 : n, 0, 0, 0); return x.getTime(); };
  const fill = (a, b) => {
    for (let t = a; b - t >= 45 * 60000;) {
      const e = Math.min(nextCut(t), b);
      const best = e - t >= 45 * 60000 ? bestAt((t + e) / 2) : null;
      const prev = out[out.length - 1];
      if (best && !(prev && prev.fill && prev.place === best.place && prev.alt === best.alt)) {
        out.push({ t, fill: true, place: best.place, alt: best.alt, icon: best.icon, own: best.own, text: best.text + (best.alt ? `. Auch gut: ${best.alt}` : '') });
      }
      t = e;
    }
  };
  let cur = now;
  for (const st of stops) {
    if (st.t > cur) fill(cur, st.t);
    out.push(st);
    cur = Math.max(cur, st.until);
  }
  fill(cur, until);
  return out;
}

function planCard(now) {
  const until = now + 8 * 36e5;
  const list = planStops(now, until).slice(0, 8);
  // Steht der erste Lückenfüller schon groß in der Jetzt-Karte, hier nicht noch einmal zeigen
  const j = jetztPick(now);
  if (list[0] && list[0].fill && list[0].t <= now && j && j.lvl === 'tip' && j.place === list[0].place) list.shift();
  if (!list.length) return '';
  const fest = list.some(x => !x.fill);
  return `<section class="card">
    <h2>🗓️ Dein Plan bis ${hhmm(until)} Uhr</h2>
    <ol class="plan-tl">${list.map(x => {
      const p = hpByName(x.place);
      return `<li class="${x.fill ? 'fill' : 'c-' + x.c}">
        <span class="pl-t">${x.t <= now ? 'jetzt' : (x.fill ? 'ab ' : '') + hhmm(x.t)}</span>
        <div class="grow"><b>${x.icon} ${esc(x.place)}</b><div class="sub">${esc(x.text)}</div></div>
        ${p ? `<a class="pl-go" href="${mapsDir(p.pos[0], p.pos[1])}" target="_blank" rel="noopener" aria-label="Navigation zu ${esc(x.place)}">🧭</a>` : ''}
      </li>`;
    }).join('')}</ol>
    <p class="muted small" style="margin:8px 0 0">${fest ? 'Farbig = fester Termin: Dann kommen dort viele Leute raus. ' : ''}Grau = guter Platz für die Zeit dazwischen (${list.some(x => x.fill && x.own) ? 'aus deinen Fahrten' : 'Schätzung'}).</p>
  </section>`;
}

/* ---------- Stauradar: Verkehrslage Stadt Köln + Meldungen der Autobahn GmbH ---------- */

// Quellen (beide offen und kostenlos): Geoportal der Stadt Köln (113 Hauptstraßen: frei / zähfließend / Stau,
// dazu Baustellen und Sperrungen) und verkehr.autobahn.de (Staus und Sperrungen auf den Autobahnen).
// Abruf nur, wenn du das Stauradar ansiehst oder auf „Aktualisieren“ tippst – das spart Datenvolumen.
const STAU_URL = 'https://geoportal.stadt-koeln.de/arcgis/rest/services/verkehr/verkehrskalender/MapServer';
const AB_ROADS = ['A1', 'A3', 'A4', 'A57', 'A59', 'A555', 'A559'];
const AB_KM = 20;
const STAU = { 0: ['frei', '#37c871'], 1: ['zähfließend', '#ffaa00'], 2: ['Stau', '#e5383b'] };
let stau = { city: null, sites: null, ab: null, at: 0, loading: false, error: '' };
let stauOn = false;
try { stauOn = localStorage.getItem('taxicoach.stau') === '1'; } catch (e) { /* ohne Speicher bleibt es aus */ }

async function getJson(url, ms = 12000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}

// GeoJSON-Linien ([lon, lat]) in Leaflet-Linien ([lat, lon])
function geoLines(g) {
  if (!g || !g.coordinates) return [];
  const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
  return parts.map(p => p.map(c => [c[1], c[0]]));
}

function abNear(x) {
  const pts = [];
  if (x.coordinate) pts.push([+x.coordinate.lat, +x.coordinate.long]);
  const e = String(x.extent || '').split(',').map(Number);
  if (e.length === 4 && e.every(isFinite)) pts.push([e[0], e[1]], [e[2], e[3]]);
  return pts.some(p => isFinite(p[0]) && isFinite(p[1]) && distM(MAP_CITY, p) <= AB_KM * 1000);
}

function abItem(road, kind, x) {
  const desc = (x.description || []).map(t => String(t).trim()).filter(Boolean);
  const dir = String(x.subtitle || '').trim().replace(/\s*->\s*/g, ' → ');
  const title = String(x.title || '').replace(/^A\d+\s*\|\s*/, '').trim();
  const i = desc.findIndex(t => /^Ereignismeldung/i.test(t));
  const events = i >= 0 ? desc.slice(i + 1).filter(t => t.startsWith('-')).map(t => t.replace(/^-\s*/, '')) : [];
  const jam = !!x.abnormalTrafficType || events.some(t => /stau|stockend|zähfließend/i.test(t));
  const when = desc.filter(t => /\d\d\.\d\d\.\d\d/.test(t) && !/^Die Baustelle ist/i.test(t)).slice(0, 2).join(' · ');
  return { key: [road, kind, title, dir].join('|'), road, kind, title, dir, jam, delay: Math.round(+x.delayTimeValue || 0), events, when,
    future: !!x.future, text: desc.join(' '), lines: jam ? geoLines(x.geometry) : [],
    pos: x.coordinate ? [+x.coordinate.lat, +x.coordinate.long] : null };
}

async function loadStau(force) {
  if (stau.loading) return;
  if (!force && stau.at && Date.now() - stau.at < 4 * 60000) return;
  stau.loading = true;
  const q = (layer, fields) => `${STAU_URL}/${layer}/query?where=1%3D1&outFields=${fields}&outSR=4326&geometryPrecision=5&f=geojson`;
  const [city, sites, tt, ...ab] = await Promise.allSettled([
    getJson(q(3, 'name,auslastung')),
    getJson(q(0, 'name,datum_von,datum_bis,typ,beschreibung')),
    loadTtIncidents(),
    ...AB_ROADS.flatMap(r => ['warning', 'closure'].map(k =>
      getJson(`https://verkehr.autobahn.de/o/autobahn/${r}/services/${k}`).then(j => (j[k] || []).filter(abNear).map(x => abItem(r, k, x)))))
  ]);
  let any = false;
  if (city.status === 'fulfilled' && Array.isArray(city.value.features)) {
    stau.city = city.value.features.map(f => ({ name: f.properties.name || 'Straße', a: f.properties.auslastung, lines: geoLines(f.geometry) }));
    any = true;
  }
  if (sites.status === 'fulfilled' && Array.isArray(sites.value.features)) {
    stau.sites = sites.value.features.filter(f => f.geometry && f.geometry.type === 'Point').map(f => ({ name: f.properties.name || '', von: f.properties.datum_von,
      bis: f.properties.datum_bis, typ: f.properties.typ, text: f.properties.beschreibung || '', pos: [f.geometry.coordinates[1], f.geometry.coordinates[0]] }));
    any = true;
  }
  if (tt.status === 'fulfilled') { stau.tt = tt.value; any = true; } else stau.tt = null;
  const abOk = ab.filter(r => r.status === 'fulfilled');
  if (abOk.length) {
    const seen = new Set();
    stau.ab = abOk.flatMap(r => r.value).filter(x => !seen.has(x.key) && seen.add(x.key));
    stau.abTeil = abOk.length < ab.length;
    any = true;
  }
  if (any) stau.at = Date.now();
  stau.error = any ? '' : 'Die Verkehrsdaten sind gerade nicht erreichbar. Bitte Internet prüfen und noch einmal versuchen.';
  stau.loading = false;
}

function stauSummary(now) {
  const city = stau.city || [], ab = stau.ab || [], tt = stau.tt || [];
  const d = new Date(now);
  const today = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
  return {
    jam: city.filter(x => x.a === 2), slow: city.filter(x => x.a === 1), free: city.filter(x => x.a === 0),
    none: city.filter(x => x.a !== 0 && x.a !== 1 && x.a !== 2),
    abJam: ab.filter(x => x.kind === 'warning' && x.jam).sort((a, b) => b.delay - a.delay),
    abHint: ab.filter(x => x.kind === 'warning' && !x.jam),
    abToday: ab.filter(x => x.kind === 'closure' && x.future && x.text.includes(today)),
    abFixed: ab.filter(x => x.kind === 'closure' && !x.future),
    sites: (stau.sites || []).filter(x => x.von <= now && x.bis >= now),
    ttJam: tt.filter(x => x.cat === 6).sort((a, b) => b.delay - a.delay || b.len - a.len),
    ttOther: tt.filter(x => x.cat !== 6).sort((a, b) => (a.cat === 1 ? 0 : 1) - (b.cat === 1 ? 0 : 1))
  };
}

const abLine = x => `${x.road}${x.dir ? ' ' + x.dir : ''}`;

// Karte „Stauradar“: steht im Reiter „Radar“ und unter der Karte
function stauCard(now, where) {
  const head = `<h2>🚦 Stauradar${stau.at ? ` <span class="muted small">Stand ${hhmm(stau.at)} Uhr</span>` : ''}</h2>`;
  const btns = `<div class="row" style="margin-top:12px">
      <button type="button" class="btn" data-act="stauRefresh">↻ Aktualisieren</button>
      ${where === 'radar' ? '<button type="button" class="btn primary" data-act="stauMap">Auf der Karte ›</button>' : ''}
    </div>`;
  if (!stau.at) {
    return `<section class="card stau">${head}
      <p class="${stau.error ? 'bad' : 'muted'}">${stau.error ? esc(stau.error) : stau.loading ? 'Verkehrsdaten werden geladen …' : 'Tippe auf „Aktualisieren“, dann siehst du, wo es gerade dicht ist.'}</p>${btns}</section>`;
  }
  const u = stauSummary(now);
  const row = (c, title, sub, i) => `<li class="tp">${i != null && where === 'map'
    ? `<button type="button" class="toprow" data-act="stauGo" data-i="${i}"><i class="sd" style="--c:${c}"></i><span class="grow"><b>${esc(title)}</b>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</span><span class="more">Zeigen ›</span></button>`
    : `<div class="toprow"><i class="sd" style="--c:${c}"></i><span class="grow"><b>${esc(title)}</b>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</span></div>`}</li>`;
  const idx = x => stau.city.indexOf(x);
  const cityRows = [...u.jam.map(x => row(STAU[2][1], x.name, 'Stau', idx(x))), ...u.slow.map(x => row(STAU[1][1], x.name, 'zähfließend', idx(x)))];
  const abRows = u.abJam.map(x => row(STAU[2][1], `${abLine(x)}${x.delay ? ` · +${x.delay} Min` : ''}`, [x.title, ...x.events].filter(Boolean).join(' · ')));
  const todayRows = u.abToday.map(x => row('#98a2b3', `⛔ ${abLine(x)}`, [x.title, x.when].filter(Boolean).join(' · ')));
  const more = (title, list) => list.length ? `<details class="tips-more"><summary>${title} (${list.length})</summary><ul class="list stau-more">${list.join('')}</ul></details>` : '';
  const li = (a, b) => `<li><div class="grow"><div>${esc(a)}</div>${b ? `<div class="sub">${esc(b)}</div>` : ''}</div></li>`;
  let top;
  if (stau.tt) {
    // Echter Verkehr von TomTom: alle Straßen, nicht nur die Messstellen der Stadt
    const ttIdx = x => 't' + stau.tt.indexOf(x);
    const acc = u.ttOther.filter(x => x.cat === 1), rest = u.ttOther.filter(x => x.cat !== 1);
    const worst = u.ttJam.length ? u.ttJam[0].delay : 0;
    top = `<div class="stau-kpis">
      <span class="sk" style="--c:${STAU[2][1]}"><b>${u.ttJam.length}</b> ${u.ttJam.length === 1 ? 'Stau' : 'Staus'}</span>
      <span class="sk" style="--c:${STAU[1][1]}"><b>${u.ttOther.length}</b> ${u.ttOther.length === 1 ? 'Störung' : 'Störungen'}</span>
      <span class="sk" style="--c:${worst >= 5 ? STAU[2][1] : worst >= 2 ? STAU[1][1] : STAU[0][1]}"><b>+${worst}</b> Min längster</span>
    </div>
    ${acc.length ? `<ul class="list toplist">${acc.map(x => row(STAU[2][1], '⚠️ ' + ttName(x), ttSub(x), ttIdx(x))).join('')}</ul>` : ''}
    ${u.ttJam.length ? `<ul class="list toplist">${u.ttJam.slice(0, 8).map(x => row(STAU[x.mag >= 3 ? 2 : 1][1], ttName(x), ttSub(x), ttIdx(x))).join('')}</ul>` : '<p class="good-line">✓ Kein Stau in Köln und Umgebung gemeldet.</p>'}
    ${more('Weitere Staus', u.ttJam.slice(8).map(x => li(ttName(x), ttSub(x))))}
    ${more('Pannen und gesperrte Spuren', rest.map(x => li(ttName(x), ttSub(x))))}
    ${more('Messstellen der Stadt Köln mit Stau oder zähem Verkehr', [...u.jam, ...u.slow].map(x => li(x.name, x.a === 2 ? 'Stau' : 'zähfließend')))}`;
  } else {
    top = `<p class="muted small">Der Live-Verkehr von TomTom ist gerade nicht erreichbar. Es gelten die Messstellen der Stadt Köln.</p>
    ${stau.city ? `<div class="stau-kpis">
      <span class="sk" style="--c:${STAU[2][1]}"><b>${u.jam.length}</b> Stau</span>
      <span class="sk" style="--c:${STAU[1][1]}"><b>${u.slow.length}</b> zäh</span>
      <span class="sk" style="--c:${STAU[0][1]}"><b>${u.free.length}</b> frei</span>
    </div>` : '<p class="muted">Die Verkehrslage der Stadt Köln ist gerade nicht erreichbar.</p>'}
    ${cityRows.length ? `<ul class="list toplist">${cityRows.join('')}</ul>` : stau.city ? '<p class="good-line">✓ In der Stadt läuft es: kein Stau gemeldet.</p>' : ''}`;
  }
  return `<section class="card stau">${head}
    ${top}
    <h3>Autobahn rund um Köln</h3>
    ${stau.ab ? (abRows.length ? `<ul class="list toplist">${abRows.join('')}</ul>` : '<p class="good-line">✓ Kein Stau gemeldet.</p>') : '<p class="muted">Die Autobahn-Meldungen sind gerade nicht erreichbar.</p>'}
    ${todayRows.length ? `<h3>Heute gesperrt (Autobahn)</h3><ul class="list toplist">${todayRows.join('')}</ul>` : ''}
    ${more('Weitere Autobahn-Meldungen', u.abHint.map(x => li(abLine(x), [x.title, ...x.events].filter(Boolean).join(' · '))))}
    ${more('Dauer-Sperrungen auf der Autobahn', u.abFixed.map(x => li(`${x.road}: ${x.dir || x.title}`, [x.dir ? x.title : '', x.when].filter(Boolean).join(' · '))))}
    ${more('Baustellen und Sperrungen in der Stadt', u.sites.map(x => li(x.name, x.text)))}
    ${btns}
    <p class="muted small" style="margin-top:10px">Quellen: ${stau.tt ? 'TomTom (Live-Verkehr auf allen Straßen), ' : ''}Stadt Köln (Baustellen und ${(stau.city || []).length} Messstrecken) und Autobahn GmbH (bis ${AB_KM} km um Köln).${where === 'map' ? ' Farben auf der Karte: grün = frei, gelb und orange = langsam, rot = Stau, grau = gesperrt. 🚧 Baustellen beim Hineinzoomen.' : ''} Für die Fahrzeit zu einem Vorschlag geht dein Halteplatz oder dein Standort an TomTom.</p>
  </section>`;
}

// Straßen farbig auf die Karte zeichnen
function drawStau() {
  const L = window.L, map = mapState.map, lay = mapState.stauLayer;
  if (!L || !map || !lay) return;
  lay.clearLayers();
  mapState.stauLines = {};
  if (!mapState.ttFlow) {
    mapState.ttFlow = L.tileLayer(`${TT_API}/traffic/map/4/tile/flow/relative/{z}/{x}/{y}.png?key=${TT_KEY}&thickness=3&tileSize=512`,
      { tileSize: 512, zoomOffset: -1, maxZoom: 19, opacity: 0.85, attribution: 'Verkehr © TomTom' });
  }
  if (!stauOn) { map.removeLayer(lay); map.removeLayer(mapState.ttFlow); return; }
  map.addLayer(mapState.ttFlow);
  map.addLayer(lay);
  const now = Date.now();
  const order = [...(stau.city || [])].sort((a, b) => (STAU[a.a] ? a.a : -1) - (STAU[b.a] ? b.a : -1));   // Stau zuletzt = oben
  for (const x of (stau.tt ? [] : order)) {   // mit TomTom zeigen die Verkehrs-Kacheln alle Straßen
    if (!x.lines.length) continue;
    const st = STAU[x.a];
    const style = st ? { color: st[1], weight: x.a === 2 ? 7 : x.a === 1 ? 6 : 3.5, opacity: x.a === 0 ? 0.75 : 0.95 } : { color: '#6b7480', weight: 2, opacity: 0.6, dashArray: '4 6' };
    mapState.stauLines[stau.city.indexOf(x)] = L.polyline(x.lines, style)
      .bindPopup(`<b>${esc(x.name)}</b><br>${st ? st[0] : 'gerade kein Messwert'}`, { maxWidth: 260 }).addTo(lay);
  }
  // Staus und Störungen von TomTom: die Farbe kommt aus den Verkehrs-Kacheln, hier nur zum Antippen
  (stau.tt || []).forEach((x, i) => {
    const jam = x.cat === 6;
    const pop = `<b>${esc(ttName(x))}</b><br>${esc(ttSub(x))}`;
    mapState.stauLines['t' + i] = L.polyline(x.lines, { color: jam ? STAU[2][1] : '#e6eaef', weight: 12, opacity: jam ? 0.3 : 0.22 }).bindPopup(pop, { maxWidth: 260 }).addTo(lay);
    if (x.cat === 1 || x.cat === 14) {
      L.marker(x.lines[0][0], { icon: L.divIcon({ className: 'stauico', html: '<span>⚠️</span>', iconSize: [22, 22] }) }).bindPopup(pop, { maxWidth: 260 }).addTo(lay);
    }
  });
  for (const x of (stau.ab || [])) {
    if (x.kind === 'warning' && x.jam && x.lines.length) {
      L.polyline(x.lines, { color: STAU[2][1], weight: 7, opacity: 0.95 })
        .bindPopup(`<b>${esc(abLine(x))}</b>${x.delay ? ` · +${x.delay} Min` : ''}<br>${esc([x.title, ...x.events].filter(Boolean).join(' · '))}`, { maxWidth: 260 }).addTo(lay);
    } else if (x.kind === 'closure' && x.pos && (!x.future || x.text.includes(`${pad(new Date(now).getDate())}.${pad(new Date(now).getMonth() + 1)}.`))) {
      L.marker(x.pos, { icon: L.divIcon({ className: 'stauico', html: '<span>⛔</span>', iconSize: [22, 22] }) })
        .bindPopup(`<b>${esc(x.road + ': ' + (x.dir || x.title))}</b><br>${esc([x.dir ? x.title : '', x.when].filter(Boolean).join(' · '))}`, { maxWidth: 260 }).addTo(lay);
    }
  }
  const sites = L.layerGroup();
  for (const x of (stau.sites || [])) {
    if (x.von > now || x.bis < now) continue;
    L.marker(x.pos, { icon: L.divIcon({ className: 'stauico small', html: '<span>🚧</span>', iconSize: [18, 18] }) })
      .bindPopup(`<b>${esc(x.name)}</b><br>${esc(x.text)}`, { maxWidth: 260 }).addTo(sites);
  }
  mapState.stauSites = sites;
  const zoom = () => { if (!mapState.map || !stauOn) return; if (map.getZoom() >= 14) lay.addLayer(sites); else lay.removeLayer(sites); };
  if (mapState.stauZoom) map.off('zoomend', mapState.stauZoom);
  mapState.stauZoom = zoom;
  map.on('zoomend', zoom);
  zoom();
}

// Karte und Kasten darunter auffrischen, ohne die Kartenansicht zu verlieren
function updateStau() {
  const fab = document.querySelector('.mapfab.stau');
  if (fab) fab.classList.toggle('on', stauOn);
  const box = $('#stauBox');
  if (box) box.innerHTML = stauOn ? stauCard(Date.now(), 'map') : '';
  drawStau();
}

/* ---------- TomTom: echter Verkehr (Fahrzeit, Staus, Farben auf der Karte) ---------- */

// Der Schlüssel darf hier stehen: Er gehört zu einem kostenlosen Konto und ist bei TomTom
// auf die Adresse dieser App beschränkt (Domain whitelisting). Von anderen Seiten aus wird er abgelehnt.
const TT_KEY = '3GyJbdPWVwnw2ytECYccVA0nQZwx0YIS';
const TT_API = 'https://api.tomtom.com';
const TT_BBOX = '6.75,50.82,7.20,51.08';   // Köln mit Umland
const TT_DAY_MAX = 1800;                    // frei sind 2.500 Abfragen am Tag – die App bleibt deutlich darunter

// Zählt die Abfragen des Tages mit. false = für heute ist Schluss (Karte und Stadt-Daten laufen weiter).
function ttBudget() {
  const day = dayKey(Date.now());
  let c;
  try { c = JSON.parse(localStorage.getItem('taxicoach.tt') || '{}'); } catch (e) { c = {}; }
  if (!c || c.day !== day) c = { day, n: 0 };
  if (c.n >= TT_DAY_MAX) return false;
  c.n++;
  try { localStorage.setItem('taxicoach.tt', JSON.stringify(c)); } catch (e) { /* dann wird eben nicht gezählt */ }
  return true;
}

// Staus, Unfälle, Pannen und gesperrte Spuren (ohne Baustellen und Vollsperrungen – die kommen von der Stadt)
async function loadTtIncidents() {
  if (!ttBudget()) throw new Error('Tagesgrenze');
  const fields = '{incidents{geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description},from,to,length,delay,roadNumbers}}}';
  const j = await getJson(`${TT_API}/traffic/services/5/incidentDetails?key=${TT_KEY}&bbox=${TT_BBOX}&fields=${encodeURIComponent(fields)}&language=de-DE&categoryFilter=0,1,2,3,4,5,6,7,10,11,14&timeValidityFilter=present`);
  return (j.incidents || []).map(x => {
    const p = x.properties || {};
    const text = [...new Set((p.events || []).map(e => e.description).filter(Boolean))].join(', ');
    return { cat: p.iconCategory, mag: p.magnitudeOfDelay || 0, delay: Math.round((p.delay || 0) / 60), len: Math.round(p.length || 0),
      from: p.from || '', to: p.to || '', road: (p.roadNumbers || []).find(r => /^[AB]\d/.test(r)) || '', text: text || 'Störung', lines: geoLines(x.geometry) };
  }).filter(x => x.lines.length && x.lines[0].length);
}

const ttName = x => (x.road ? x.road + ': ' : '') + (x.from && x.to && x.from !== x.to ? `${x.from} → ${x.to}` : x.from || x.to || 'Straße');
const ttSub = x => [x.text, x.delay ? `+${x.delay} Min` : '', x.len >= 100 ? fmtDist(x.len) : ''].filter(Boolean).join(' · ');

// Von hier aus wird gerechnet: der gewählte Halteplatz, sonst der zuletzt abgerufene Standort
function myFrom() {
  const here = S.stand ? hpByName(S.stand.name) : null;
  return here ? here.pos : posFresh() ? [myPos.lat, myPos.lon] : null;
}

// Echte Fahrzeit mit Verkehr. Je Ziel wird der Wert 5 Minuten gemerkt (solange man sich kaum bewegt hat).
const ttEta = new Map();   // Ziel → { from, at, v, p }   v = null: Abfrage hat nicht geklappt
const ttKey = b => b[0].toFixed(4) + ',' + b[1].toFixed(4);

// Sofort: gemerkter Wert ({ min, delay, km }), null (nicht erreichbar) oder undefined (noch nicht gefragt)
function etaGet(a, b) {
  const e = ttEta.get(ttKey(b));
  return e && !e.p && Date.now() - e.at < 5 * 60000 && distM(e.from, a) < 500 ? e.v : undefined;
}

function etaLoad(a, b) {
  const k = ttKey(b), e = ttEta.get(k);
  if (e && e.p) return e.p;
  const known = etaGet(a, b);
  if (known !== undefined) return Promise.resolve(known);
  const done = v => { ttEta.set(k, { from: a, at: Date.now(), v }); return v; };
  if (navigator.onLine === false || !ttBudget()) return Promise.resolve(done(null));
  const p = getJson(`${TT_API}/routing/1/calculateRoute/${a[0]},${a[1]}:${b[0]},${b[1]}/json?key=${TT_KEY}&traffic=true&travelMode=car&routeRepresentation=summaryOnly&computeTravelTimeFor=all`, 8000)
    .then(j => {
      const s = j.routes[0].summary;
      const free = s.noTrafficTravelTimeInSeconds || s.travelTimeInSeconds;
      return done({ min: Math.max(1, Math.round(s.travelTimeInSeconds / 60)), delay: Math.max(0, Math.round((s.travelTimeInSeconds - free) / 60)), km: s.lengthInMeters / 1000 });
    })
    .catch(() => done(null));
  ttEta.set(k, { from: a, at: Date.now(), v: undefined, p });
  return p;
}

// Lohnt der Weg nicht? Ab 4 Minuten Zeitverlust, oder wenn ein kurzer Weg fast doppelt so lange dauert.
const etaSlow = e => !!e && (e.delay >= 4 || (e.delay >= 2 && e.delay >= 0.4 * (e.min - e.delay)));
const etaText = e => `${e.min} Min Fahrt` + (e.delay >= 2 ? `, davon ${e.delay} Min Stau` : '');
const etaSpeech = e => `${e.min} Minuten Fahrt` + (e.delay >= 2 ? `, davon ${e.delay} Minuten Stau.` : '. Der Weg ist frei.');

// Fahrzeiten zu allen Vorschlägen des Leerlauf-Weckers holen
function idleEtas() {
  const a = idleAdvice(Date.now()), from = myFrom();
  return a && from ? Promise.all(a.list.map(c => etaLoad(from, c.p.pos))) : Promise.resolve();
}

// Schnellster Weg mit dem Verkehr von jetzt – samt der Staus, die genau auf diesem Weg liegen.
// null = TomTom nicht erreichbar oder Tagesgrenze erreicht (dann rechnet die App ohne Verkehr weiter).
const JAM_WORD = { JAM: 'Stau', ROAD_WORK: 'Baustelle', ROAD_CLOSURE: 'Sperrung' };
async function ttRoute(a, b) {
  if (navigator.onLine === false || !ttBudget()) return null;
  const base = `${TT_API}/routing/1/calculateRoute/${a.lat},${a.lon}:${b.lat},${b.lon}/json?key=${TT_KEY}&traffic=true&travelMode=car&computeTravelTimeFor=all&sectionType=traffic`;
  // Mit Straßennamen fragen; falls TomTom das einmal ablehnt, noch einmal ohne
  for (const extra of ['&instructionsType=coded&language=de-DE', '']) {
    try {
      const j = await getJson(base + extra, 10000);
      const r = j.routes[0], s = r.summary;
      const pts = r.legs.flatMap(l => l.points.map(p => [p.latitude, p.longitude]));
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distM(pts[i - 1], pts[i]));
      const steps = ((r.guidance || {}).instructions || []).map(x => ({ i: x.pointIndex, n: x.street || (x.roadNumbers || [])[0] || '' })).filter(x => x.n);
      const streetAt = i => { let n = ''; for (const x of steps) { if (x.i > i) break; n = x.n; } return n; };
      const jams = (r.sections || []).filter(x => x.sectionType === 'TRAFFIC' && x.endPointIndex > x.startPointIndex).map(x => ({
        word: JAM_WORD[x.simpleCategory] || 'Störung', sec: x.delayInSeconds || 0, kmh: x.effectiveSpeedInKmh || 0,
        at: cum[x.startPointIndex], len: cum[x.endPointIndex] - cum[x.startPointIndex],
        street: streetAt(Math.floor((x.startPointIndex + x.endPointIndex) / 2)), line: pts.slice(x.startPointIndex, x.endPointIndex + 1) }));
      const free = s.noTrafficTravelTimeInSeconds || s.travelTimeInSeconds;
      return { km: s.lengthInMeters / 1000, min: s.travelTimeInSeconds / 60, delay: Math.max(0, Math.round((s.travelTimeInSeconds - free) / 60)), pts, jams, at: Date.now() };
    } catch (e) { /* nächster Versuch */ }
  }
  return null;
}

// Nur was wirklich aufhält: Staus ab einer halben Minute, Baustellen und Sperrungen immer
const routeJams = tt => tt.jams.filter(x => x.sec >= 30 || x.word !== 'Stau');
const jamSub = x => [x.word, x.at < 50 ? 'gleich am Start' : 'nach ' + fmtDist(x.at), x.len >= 30 ? fmtDist(x.len) + ' lang' : '',
  x.sec >= 45 ? '+' + Math.round(x.sec / 60) + ' Min' : x.sec > 0 ? 'unter 1 Min' : ''].filter(Boolean).join(' · ');
// Eine Zeile: Wie sieht der Weg aus? → [Farbe, Text]
function routeHead(tt) {
  const jams = routeJams(tt), n = jams.length;
  const more = tt.delay >= 2 ? ` – ${tt.delay} Min länger` : '';
  if (n) return ['slow', `🔴 ${n === 1 ? '1 ' + jams[0].word : n + (jams.every(x => x.word === 'Stau') ? ' Staus' : ' Störungen')} auf dem Weg${more}`];
  if (tt.delay >= 2) return ['mid', `🟡 Zäher Verkehr – ${tt.delay} Min länger als bei freier Straße`];
  return ['', '🟢 Kein Stau auf dem Weg'];
}

// Die berechnete Strecke auf der Karte: blau der Weg, rot die Staus darauf
function drawRoute(fit) {
  const L = window.L, map = mapState.map, tt = route.tt;
  if (mapState.routeLayer && map) map.removeLayer(mapState.routeLayer);
  mapState.routeLayer = null;
  if (!L || !map || !route.onMap || !tt || !route.to) return;
  const lay = L.layerGroup().addTo(map);
  mapState.routeLayer = lay;
  L.polyline(tt.pts, { color: '#0b0d10', weight: 9, opacity: 0.55, interactive: false }).addTo(lay);
  const line = L.polyline(tt.pts, { color: '#3d8bfd', weight: 5, opacity: 0.95, interactive: false }).addTo(lay);
  for (const x of routeJams(tt)) {
    L.polyline(x.line, { color: STAU[2][1], weight: 9, opacity: 0.95 })
      .bindPopup(`<b>${esc(x.street || x.word)}</b><br>${esc(jamSub(x))}`, { maxWidth: 260 }).addTo(lay);
  }
  L.marker([route.to.lat, route.to.lon], { icon: L.divIcon({ className: 'stauico', html: '<span>🏁</span>', iconSize: [22, 22] }), zIndexOffset: 1200 })
    .bindPopup(`<b>Ziel</b><br>${esc(route.to.label)}`, { maxWidth: 260 }).addTo(lay);
  if (fit) { mapState.followed = true; map.fitBounds(line.getBounds(), { padding: [36, 36], maxZoom: 16, animate: false }); }
}

/* ---------- Leerlauf-Wecker: nächster guter Platz, mit Blick auf den Stau ---------- */

// Lage eines Punktes zur geraden Linie A–B: Abstand in Metern und Stelle entlang der Linie (0 = A, 1 = B)
function nearLine(p, a, b) {
  const kx = Math.cos(a[0] * Math.PI / 180) * 111320, ky = 110540;
  const px = (p[1] - a[1]) * kx, py = (p[0] - a[0]) * ky, bx = (b[1] - a[1]) * kx, by = (b[0] - a[0]) * ky;
  const len = bx * bx + by * by;
  const t = len ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
  return { d: Math.hypot(px - t * bx, py - t * by), t };
}

// Läuft diese Straße ein gutes Stück an der Luftlinie entlang? (Eine Straße, die nur kreuzt, zählt nicht.)
function runsAlong(lines, a, b) {
  const len = distM(a, b);
  let lo = 1, hi = 0;
  for (const l of lines) for (const p of l) { const n = nearLine(p, a, b); if (n.d <= 300) { lo = Math.min(lo, n.t); hi = Math.max(hi, n.t); } }
  return (hi - lo) * len >= Math.max(400, 0.25 * len);
}

// Stau oder zäher Verkehr nahe der Luftlinie von a nach b. null = keine frischen Verkehrsdaten.
function stauOnWay(a, b) {
  if (!stau.city || Date.now() - stau.at > 12 * 60000) return null;
  return stau.city.filter(x => (x.a === 1 || x.a === 2) && runsAlong(x.lines, a, b))
    .sort((x, y) => y.a - x.a).map(x => ({ name: x.name.split(' - ')[0], a: x.a }));
}

function idleSinceT() {
  const sh = activeShift();
  if (!sh) return 0;
  if (S.stand) return S.stand.since;
  const last = S.rides.filter(r => r.shiftId === sh.id).sort((a, b) => b.t - a.t)[0];
  return last ? last.t : sh.start;
}

// Vorschlag: der beste andere Platz – möglichst einer, zu dem der Weg frei ist
function idleAdvice(now) {
  const cur = S.stand ? S.stand.name : '';
  const from = myFrom();
  const cands = [];
  const add = (place, why) => { if (place && place !== cur && !cands.some(c => c.place === place) && hpByName(place)) cands.push({ place, why }); };
  const j = jetztPick(now);
  if (j && j.lvl !== 'tip') add(j.place, j.why);
  const mb = myBestNow(now);
  if (mb) add(mb.place, `Dein bester Platz um diese Zeit (${eur0(mb.perHour)}/Std)`);
  if (HAS_UMFELD) {
    const nearPool = from ? HP.filter(p => p.pos && distM(from, p.pos) <= 4000) : HP;
    for (const x of diverse(potentialRanking(now, nearPool, 40), 4)) add(x.p.name, `Viel los um diese Zeit: ${x.pot.why.join(', ')}`);
    for (const x of diverse(potentialRanking(now, HP, 40), 2)) add(x.p.name, `Viel los um diese Zeit: ${x.pot.why.join(', ')}`);
  }
  const list = cands.slice(0, 5).map(c => {
    const p = hpByName(c.place);
    // eta = echte Fahrzeit von TomTom (wenn schon da), block = grobe Prüfung mit den Messstellen der Stadt
    return Object.assign(c, { p, d: from ? distM(from, p.pos) : null, eta: from ? etaGet(from, p.pos) : undefined, block: from ? stauOnWay(from, p.pos) : null });
  });
  if (!list.length) return null;
  // Fehlende Fahrzeiten im Hintergrund holen und die Karte danach einmal neu zeichnen
  if (from && list.some(c => c.eta === undefined)) {
    Promise.all(list.map(c => etaLoad(from, c.p.pos))).then(() => { if (tab === 'heute' && !sheetOpen() && !S.trip) render(); });
  }
  const bad = c => c.eta ? etaSlow(c.eta) : !!(c.block && c.block.length);
  const pick = list.find(c => !bad(c)) || list[0];
  return { pick, first: list[0], list };
}

const blockText = b => `${b[0].a === 2 ? 'Stau' : 'Zäher Verkehr'} auf ${b.slice(0, 2).map(x => x.name).join(' und ')}`;

function idleCardHtml(now, idleMin) {
  const a = idleAdvice(now);
  if (!a) return `<section class="card hint warn"><h2>⏰ Seit ${idleMin} Minuten keine Fahrt</h2><p>Wechsle den Standort.</p></section>`;
  const x = a.pick;
  const way = x.eta ? `<p class="${etaSlow(x.eta) ? 'bad' : 'good-line'}">🚗 ${esc(etaText(x.eta))}${x.eta.delay < 2 ? ' – der Weg ist frei' : ''}</p>`
    : !x.block ? '' : x.block.length ? `<p class="bad">⚠️ Auf dem Weg: ${esc(blockText(x.block))}</p>` : '<p class="good-line">✓ Kein Stau auf dem Weg gemeldet</p>';
  const f = a.first;
  const skipped = f === x ? ''
    : f.eta && etaSlow(f.eta) ? `<p class="muted small">${esc(f.place)} wäre sonst die erste Wahl – dorthin sind es aber ${f.eta.min} Min, davon ${f.eta.delay} Min Stau.</p>`
    : !f.eta && f.block && f.block.length ? `<p class="muted small">${esc(f.place)} wäre sonst die erste Wahl – auf dem Weg dorthin ist aber ${esc(blockText(f.block).replace(/^Zäher/, 'zäher'))}.</p>` : '';
  const dist = x.eta ? `${x.eta.km.toFixed(1).replace('.', ',')} km` : x.d != null ? `${fmtDist(x.d)} Luftlinie` : '';
  return `<section class="card hint warn">
    <h2>⏰ Seit ${idleMin} Minuten keine Fahrt</h2>
    <p class="muted small" style="margin:0">Wechsle den Standort. Vorschlag:</p>
    <div class="j-place" style="font-size:28px">${esc(x.place)}</div>
    <div class="sub">${esc(x.why)}${dist ? ` · ${dist}` : ''}</div>
    ${way}${skipped}
    <div class="row" style="margin-top:10px">
      <a class="btn primary" href="${mapsDir(x.p.pos[0], x.p.pos[1])}" target="_blank" rel="noopener">🧭 Hinfahren</a>
      <button type="button" class="btn" data-act="standPick">Platz wechseln</button>
    </div>
  </section>`;
}

/* ---------- Sprachansage ---------- */

// Liest Hinweise laut vor. Geht nur, solange die App offen und der Bildschirm an ist.
const canSpeak = () => 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

// Text so umformen, dass er gesprochen gut klingt
function speakText(t) {
  return String(t)
    .replace(/[\u{1F000}-\u{1FFFF}\u{2190}-\u{21FF}\u{2300}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, m => m === '→' ? ' nach ' : ' ')
    .replace(/(\d{1,2}):(\d{2})(?:\s*Uhr\b)?/g, (m, h, mi) => `${+h} Uhr${+mi ? ' ' + +mi : ''}`)
    .replace(/€\s*\/\s*Std\.?/g, ' Euro pro Stunde').replace(/€/g, ' Euro')
    .replace(/\+\s*(\d+)\s*Min\b\.?/g, 'plus $1 Minuten').replace(/\bMin\b\.?/g, 'Minuten').replace(/\bStd\b\.?/g, 'Stunden')
    .replace(/\bca\.\s*/g, 'circa ').replace(/\bHbf\b/g, 'Hauptbahnhof').replace(/\bBhf\b/g, 'Bahnhof').replace(/\bBf\b/g, 'Bahnhof')
    .replace(/->/g, ' nach ').replace(/\s[–-]\s/g, ', ').replace(/[()]/g, ', ').replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').replace(/,\s*([,.])/g, '$1').replace(/[,\s]+$/, '').trim();
}

function speak(text, force) {
  if (!canSpeak() || (!force && !S.settings.voice)) return false;
  try {
    const u = new SpeechSynthesisUtterance(speakText(text));
    u.lang = 'de-DE';
    const v = speechSynthesis.getVoices().find(x => /^de/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
    return true;
  } catch (e) { return false; }
}


function jetztSpeech(now) {
  const j = jetztPick(now);
  return j ? `${j.label}: ${j.place}. ${j.why}.` : 'Gerade nichts Besonderes.';
}

// Was angesagt wird: „jetzt hinfahren“, 15 Minuten vor dem Schluss einer Veranstaltung, Bahn-Störungen und Regen
function announceList(now) {
  const out = [];
  for (const x of radarItems(now)) {
    if (x.prio >= 3) out.push({ key: 'hot|' + x.text, text: `${x.text}.${x.stand ? ` Halteplatz ${x.stand}.` : ''}` });
    else if (x.kind === 'laeuft' && x.stand && x.ev.end - 20 * 60000 - now <= 15 * 60000) {
      out.push({ key: 'pre|' + x.ev.titel + '|' + x.ev.end,
        text: `In ${Math.max(1, Math.round((x.ev.end - 20 * 60000 - now) / 60000))} Minuten am Platz ${x.stand} sein. ${x.ev.titel} endet circa ${hhmm(x.ev.end)}.` });
    } else if (!x.ev && x.prio === 2 && ['🚆', '🕐', '⚠️', '🌧️', '🌦️'].includes(x.icon)) {
      out.push({ key: 'info|' + x.text, text: `${x.text}.${x.stand ? ` Halteplatz ${x.stand}.` : ''}` });
    }
  }
  return out;
}

const spoken = new Set();
let voiceReady = false;
function announce(now) {
  const list = announceList(now);
  // Beim Öffnen oder Einschalten nicht alles auf einmal vorlesen: Was schon da ist, gilt als bekannt
  if (!voiceReady) { voiceReady = true; list.forEach(x => spoken.add(x.key)); return; }
  for (const x of list) if (!spoken.has(x.key)) { spoken.add(x.key); speak(x.text); }
}

// Bildschirm anlassen, solange Ansage und Schicht laufen (sonst schläft das Handy ein und es kommt keine Ansage)
let wakeLock = null;
function keepAwake() {
  const want = !!S.settings.voice && !!activeShift() && !document.hidden;
  if (want && !wakeLock && navigator.wakeLock) {
    navigator.wakeLock.request('screen').then(l => { wakeLock = l; l.addEventListener('release', () => { wakeLock = null; }); }).catch(() => {});
  } else if (!want && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

// Läuft alle 30 Sekunden: Leerlauf-Wecker und Ansagen
const idleRung = new Set();
function watchTick() {
  if (document.hidden) return;
  const now = Date.now();
  keepAwake();
  if (S.settings.voice) announce(now);
  if (!activeShift() || S.trip) return;
  const since = idleSinceT(), idleMin = Math.floor((now - since) / 60000);
  if (idleMin < 20) return;
  const key = since + '|' + Math.floor(idleMin / 20);   // nach 20, 40, 60 … Minuten je einmal
  if (idleRung.has(key)) return;
  idleRung.add(key);
  // Erst frische Verkehrsdaten und echte Fahrzeiten holen, dann melden
  const fresh = stau.at && now - stau.at < 5 * 60000;
  (fresh ? Promise.resolve() : loadStau(false).catch(() => {})).then(idleEtas).catch(() => {}).then(() => {
    if (!activeShift() || S.trip) return;
    const a = idleAdvice(Date.now());
    const x = a && a.pick;
    toast(x ? `⏰ ${idleMin} Min ohne Fahrt – Vorschlag: ${x.place}` : `⏰ ${idleMin} Min ohne Fahrt – Standort wechseln`);
    const way = !x ? '' : x.eta ? etaSpeech(x.eta) : x.block ? (x.block.length ? 'Achtung: ' + blockText(x.block) + '.' : 'Kein Stau auf dem Weg gemeldet.') : '';
    speak(`Seit ${idleMin} Minuten keine Fahrt.` + (x ? ` Vorschlag: ${x.place}. ${way}` : ' Wechsle den Standort.'));
    if (tab === 'heute' && !sheetOpen()) render();
  });
}

// Reiter „Radar“: alles auf einen Blick
// Farbe je Ort – gleich in Liste und Zeitstrahl: Stadion grün, Arena rot, Messe blau, Konzerthallen lila
function evColor(ev) {
  if (!ev) return 'ko';
  if (ev.messe) return 'me';
  if (ev.art === 'Weihnachtsmarkt') return 'wm';
  if (ev.art === 'Fußball' || /Stadion|Sportpark/i.test(ev.ort || '')) return 'fb';
  if (/LANXESS/i.test(ev.ort || '')) return 'ar';
  return 'ko';
}

// „in 25 Min“, „in 3 Std“, „morgen“
function inDur(t, now) {
  const min = Math.round((t - now) / 60000);
  if (min <= 0) return 'jetzt';
  if (!sameDay(t, now)) return sameDay(t, now + 864e5) ? 'morgen' : DAYS_LONG[dow(t)];
  if (min < 60) return `in ${min} Min`;
  const h = Math.floor(min / 60), m = min % 60;
  return h < 3 && m >= 10 ? `in ${h}:${pad(m)} Std` : `in ${h} Std`;
}

// Eine Zeile im Radar. Veranstaltungen zeigen groß, wann die Leute RAUSKOMMEN.
function radarRow(x, now) {
  const ev = x.ev;
  if (!ev) return `<li><span class="ico">${x.icon}</span>
    <div class="grow"><div><b>${esc(x.text)}</b></div><div class="sub">${esc(x.sub)}</div></div></li>`;
  const c = evColor(ev);
  const anreise = x.kind === 'anreise';
  const t = anreise ? ev.start : ev.end;
  const label = anreise ? 'Beginn' : x.kind === 'raus' ? 'raus' : 'Ende';
  const when = x.kind === 'raus' ? 'JETZT' : inDur(t, now);
  const sub = x.kind || x.ownSub ? x.sub : `ab ${hhmm(ev.end - 20 * 60000)} am Platz ${ev.stand} sein · Beginn ${hhmm(ev.start)}`;
  return `<li class="rv${ev.groesse === 'XL' ? ' xl' : ''}${x.kind === 'raus' ? ' now' : ''}">
    <div class="rv-time c-${c}"><small>${label}</small><b>${hhmm(t)}</b><small>${esc(when)}</small></div>
    <div class="grow">
      <div class="rv-tags"><span class="tag c-${c}">${esc(ev.ort)}</span>${ev.groesse === 'XL' ? '<span class="tag big">GROSS</span>' : ''}</div>
      <div class="rv-title">${esc(ev.titel)}</div>
      <div class="sub">${esc(sub)}</div>
    </div></li>`;
}

// Ende des Zeitstrahls: abends bis 2 Uhr nachts, nach Mitternacht bis 6 Uhr früh
function nightEnd(now) {
  const d = new Date(now);
  if (d.getHours() < 6) d.setHours(6, 0, 0, 0);
  else { d.setDate(d.getDate() + 1); d.setHours(2, 0, 0, 0); }
  return d.getTime();
}
const nightLabel = now => new Date(now).getHours() < 6 ? 'Bis 6 Uhr früh' : 'Bis 2 Uhr nachts';

// Zeitstrahl: von jetzt bis zum Ende der Nacht – wann kommen wo die Leute raus?
function radarTimeline(now) {
  const d = radar.data;
  if (!d) return '';
  const t0 = new Date(now); t0.setMinutes(0, 0, 0);
  const a = t0.getTime();
  const b = nightEnd(now);
  const pct = t => Math.max(0, Math.min(100, (t - a) / (b - a) * 100));
  const rows = [];
  for (const e of d.veranstaltungen || []) {
    if (e.abgesagt || e.groesse === 'M') continue;
    const start = parseLocal(e.beginn), end = start + (e.dauer || 165) * 60000;
    if (end + 40 * 60000 <= now || start >= b) continue;
    rows.push({ start, end, hot0: end - 20 * 60000, hot1: end + 40 * 60000, c: evColor(e), xl: e.groesse === 'XL',
      lab: `${hhmm(end)} ${e.stand}` });
  }
  const wd = dow(now);
  for (const m of d.messen || []) {
    const von = parseLocal(m.von), bis = parseLocal(m.bis) + 864e5;
    const s = new Date(now); s.setHours(16, 0, 0, 0);
    const hot0 = s.getTime(), hot1 = hot0 + 3 * 36e5;
    if (wd !== 6 && now >= von && now < bis && hot1 > now) {
      rows.push({ start: hot0 - 6 * 36e5, end: hot0, hot0, hot1, c: 'me', xl: true, lab: `16–19 Messe` });
    }
  }
  const wmRow = wmTimelineRow(now);
  if (wmRow && wmRow.hot0 < b) rows.push(wmRow);
  if (!rows.length) return `<section class="card"><h2>🕐 ${nightLabel(now)}</h2>
    <p class="muted">Keine großen Termine mehr – normaler Betrieb.</p></section>`;
  rows.sort((x, y) => x.hot0 - y.hot0);

  const ticks = [];
  const step = b - a <= 8 * 36e5 ? 1 : 3;
  for (let t = a + 36e5; t < b; t += 36e5) {
    const h = new Date(t).getHours();
    if (h % step === 0) ticks.push(`<span class="tl-tick${h === 0 ? ' mid' : ''}" style="left:${pct(t)}%">${h}</span>`);
  }
  const row = r => {
    const l = pct(r.hot0), w = Math.max(1.5, pct(r.hot1) - l);
    const rl = pct(r.start), rw = Math.max(0, l - rl);
    const right = l > 62;
    return `<div class="tl-row${r.xl ? ' xl' : ''}">
      <i class="tl-run c-${r.c}" style="left:${rl}%;width:${rw}%"></i>
      <i class="tl-hot c-${r.c}" style="left:${l}%;width:${w}%"></i>
      <span class="tl-lab" style="${right ? `right:${100 - l - w}%;text-align:right` : `left:${l}%`}">${esc(r.lab)}</span>
    </div>`;
  };
  return `<section class="card">
    <h2>🕐 ${nightLabel(now)}</h2>
    <div class="tl">
      <div class="tl-ticks">${ticks.join('')}</div>
      <div class="tl-now" style="left:${pct(now)}%"></div>
      ${rows.map(row).join('')}
    </div>
    <p class="muted small" style="margin:8px 0 0">Dicker Strich = Leute kommen raus, dann dort stehen. Dünn = läuft noch.</p>
  </section>`;
}

function viewRadar() {
  const now = Date.now();
  const items = radarItems(now);
  const groups = [
    ['🔥 Jetzt', items.filter(x => x.prio >= 2)],
    ['📅 Später heute', items.filter(x => x.prio === 1)],
    ['🌙 Morgen und demnächst', items.filter(x => x.prio === 0)]
  ];
  const d = radar.data;

  // Stand der einzelnen Quellen – damit du siehst, ob die App wirklich aktuell ist
  const bahnN = radar.bahn ? radar.bahn.reduce((s, b) => s + b.trains.length, 0) : 0;
  const bahnOk = radar.bahn && Date.now() - radar.bahnAt < 30 * 60000;
  const bahnHas = bahnItems(now).length;
  const rainNow = radar.rain ? radar.rain.filter(r => r.t <= now).slice(-1)[0] : null;
  const rainNext = radar.rain ? radar.rain.find(r => r.t > now && r.t - now <= 2 * 36e5 && r.mm >= 0.2) : null;
  const status = [
    ['🚆 Bahn (Hbf, Deutz)', bahnOk ? (bahnHas ? 'Störungen – siehe oben' : `keine Ausfälle · ${bahnN} Züge geprüft`) + ` · ${hhmm(radar.bahnAt)}` : 'nicht erreichbar'],
    ['🌧️ Regen', radar.rain ? (rainNow && rainNow.mm >= 0.2 ? 'es regnet' : rainNext ? `ab ca. ${hhmm(rainNext.t)}` : 'kein Regen in den nächsten 2 Std.') + ` · ${hhmm(radar.rainAt)}` : 'nicht erreichbar'],
    ['🎤 Termine (Arena, Messe, Fußball, Konzerte)', d && d.stand ? `Stand ${dm(new Date(d.stand).getTime())} ${hhmm(new Date(d.stand).getTime())}` : 'werden geladen …']
  ];

  // Kurz gesagt, was im zugeklappten Stauradar steht
  let stauHint = 'Antippen zum Laden';
  if (stau.at) {
    const u = stauSummary(now);
    if (stau.tt) {
      const n = u.ttJam.length, worst = n ? u.ttJam[0].delay : 0;
      stauHint = n ? `${n} ${n === 1 ? 'Stau' : 'Staus'} in Köln · längster +${worst} Min` : 'Kein Stau in Köln';
    } else stauHint = `${u.jam.length} Stau · ${u.slow.length} zäh (Messstellen der Stadt)`;
  }
  const card = ([title, list], empty) => `<section class="card radar ${title.startsWith('🔥') && list.some(x => x.prio >= 3) ? 'hot' : ''}">
      <h2>${title}</h2>
      ${list.length ? `<ul class="list">${list.map(x => radarRow(x, now)).join('')}</ul>` : `<p class="muted">${empty}</p>`}
    </section>`;
  const [jetzt, heute, bald] = groups;
  const bad = status.filter(x => x[1] === 'nicht erreichbar').length;

  // Oben nur, was jetzt zählt. Alles andere ist zugeklappt.
  return `${card(jetzt, 'Gerade nichts Besonderes – normaler Betrieb. Schau auf die Karte für die besten Stände.')}
    ${heute[1].length ? card(heute, '') : ''}
    ${uberRadarCard(now)}
    ${fold('stau', '🚦 Stauradar', stauHint, stauCard(now, 'radar'))}
    ${fold('tl', `🕐 Zeitleiste: ${nightLabel(now)}`, 'Wann kommen wo viele Leute raus?', radarTimeline(now))}
    ${fold('bald', '🌙 Morgen und demnächst', bald[1].length ? `${bald[1].length} ${bald[1].length === 1 ? 'Termin' : 'Termine'}` : 'Nichts angekündigt', card(bald, 'Nichts angekündigt.'))}
    ${fold('stand', 'ℹ️ Datenstand', bad ? `${bad} ${bad === 1 ? 'Quelle' : 'Quellen'} nicht erreichbar` : 'Alle Daten sind aktuell', `<section class="card">
      <table class="t">${status.map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join('')}</table>
      <p class="muted small" style="margin-top:8px">Die App prüft alle paar Minuten neu, solange sie offen ist. Alle Veranstaltungen der nächsten Tage stehen im Reiter „Woche“.</p>
      <button type="button" class="btn" data-act="radarRefresh" style="margin-top:10px">↻ Jetzt aktualisieren</button>
    </section>`)}`;
}

// Für den KI-Berater: alles, was heute und morgen ansteht
function radarForAi(now = Date.now()) {
  const items = radarItems(now);
  return items.length ? items.map(x => `- ${x.text}: ${x.sub}`).join('\n') : '';
}

/* ---------- KI-Berater (Claude) ---------- */

// Der Schlüssel liegt getrennt von den Fahrdaten und nur auf diesem Gerät:
// Er steht nicht im Programmcode und kommt nicht in die Sicherungsdatei.
const AI_KEY = 'taxicoach.aikey';
// Preise in US-Dollar je 1 Mio. Tokens (Listenpreis, nur für die Kostenschätzung in der App)
const AI_MODELS = {
  opus: { id: 'claude-opus-5-5', label: 'Beste Qualität (Opus)', input: 4, output: 20 },
  haiku: { id: 'claude-haiku-5-5', label: 'Sparsam (Haiku)', input: 0.1, output: 0.5 }
};
const aiModel = () => AI_MODELS[S.settings.aiModel] || AI_MODELS.opus;
let ai = { loading: false, text: '', error: '', t: 0, cost: null };

function getAiKey() { try { return localStorage.getItem(AI_KEY) || ''; } catch (e) { return ''; } }
function setAiKey(v) {
  try { if (v) localStorage.setItem(AI_KEY, v); else localStorage.removeItem(AI_KEY); }
  catch (e) { toast('Schlüssel konnte nicht gespeichert werden'); }
}

function aiSystemPrompt() {
  const stands = [1, 2, 3, 4, 5].map(c => {
    const names = [...new Set(HP.filter(p => p.ch === c).map(p => p.name + (p.zone ? ` (${p.zone})` : '') + (p.note ? ` – nur ${p.note}` : '')))];
    return c === 5 ? `Sonderplätze ohne Funkkanal: ${names.join(', ')}` : `Kanal ${c} (${CHANNELS[c]}): ${names.join(', ')}`;
  }).join('\n');
  return `Du bist der Umsatz-Berater in einer App für einen Taxifahrer in Köln, der neu im Beruf ist. Er fragt dich während der Schicht, wohin er als Nächstes fahren soll, und liest deine Antwort im stehenden Auto auf dem Handy.

Du bekommst die aktuelle Zeit, das Wetter, seine eigenen Messungen je Halteplatz, eine grobe Schätzung aus Kartendaten (welche Einrichtungen rund um einen Platz liegen) und einen allgemeinen Erfahrungswert. Seine eigenen Messungen sind die beste Grundlage, aber nur, wenn genug Fahrten dahinterstehen. Bei weniger als etwa 5 Fahrten an einem Platz ist die Zahl ein Hinweis und kein Beweis; sag das dann offen und stütze dich stärker auf Uhrzeit, Wochentag, Wetter und das, was über Köln allgemein bekannt ist. Erfinde keine Zahlen, Veranstaltungen oder Zugzeiten: Nutze nur die Termine aus dem Live-Radar; was dort nicht steht, kennst du nicht. Endet laut Radar bald eine Veranstaltung oder ist Messeschluss, hat das meist Vorrang.

Antworte auf Deutsch in einfachen, kurzen Sätzen, ohne Fachwörter und ohne Formatierungszeichen. Nenne zuerst einen konkreten Halteplatz aus der Liste unten, dann in einem Satz den Grund, dann eine Ausweichmöglichkeit. Wenn er gerade an einem Platz steht, sag klar, ob er bleiben oder wechseln soll. Höchstens fünf Sätze.

Halteplätze in Köln (in Klammern die Funkzone), nach Funkkanal:
${stands}`;
}

function aiContext(now, weather) {
  const L = [];
  const d = new Date(now);
  L.push(`Jetzt: ${DAYS_LONG[dow(now)]}, ${pad(d.getDate())}.${pad(d.getMonth() + 1)}., ${hhmm(now)} Uhr`);
  if (weather) L.push('Wetter in Köln: ' + weather);
  const season = seasonHint(now);
  if (season) L.push(`Besonderheit: ${season.title} – ${season.text}`);
  const rd = radarForAi(now);
  if (rd) L.push('', 'Live-Radar (Veranstaltungen und Messen von den offiziellen Seiten, Endzeiten geschätzt; Regen live):', rd);

  const sh = activeShift();
  if (sh) {
    const s = summary(sh.start, now);
    L.push(`Schicht: läuft seit ${dur(now - sh.start)}, Umsatz ${eur(s.rev)}, ${s.count} Fahrten${s.perHour ? ', ' + eur0(s.perHour) + ' pro Stunde' : ''}. Tagesziel ${eur(S.settings.goal)}.`);
  } else {
    L.push('Schicht: noch nicht gestartet.');
  }
  L.push('Standort: ' + (S.trip ? `Fahrt läuft (ab ${S.trip.place})`
    : S.stand ? `steht seit ${Math.floor((now - S.stand.since) / 60000)} Min an „${S.stand.name}“`
    : 'frei, kein Halteplatz gewählt'));

  const line = o => o.rides
    ? `- ${o.place}: ${o.rides} Fahrten, Ø ${Math.round(o.avgWait)} Min Warten, ${Math.round(o.perHour)} € pro Stunde`
    : `- ${o.place}: 0 Fahrten, ${o.wait} Min vergeblich gewartet`;
  const sorted = f => standStats(f).sort((a, b) => b.perHour - a.perHour).slice(0, 15);
  const slot = sorted(slotFilter(now));
  const all = sorted(null);
  L.push('', 'Eigene Messungen um diese Uhrzeit (gleicher Tagestyp, ± 2 Stunden):', slot.length ? slot.map(line).join('\n') : '- noch keine');
  L.push('', 'Eigene Messungen insgesamt:', all.length ? all.map(line).join('\n') : '- noch keine');

  const places = byPlace(S.rides.filter(r => r.place)).slice(0, 12);
  L.push('', 'Umsatz nach Einstiegsort (alle Fahrten, auch ohne Zeitmessung):',
    places.length ? places.map(p => `- ${p.place}: ${p.count} Fahrten, ${eur(p.rev)} gesamt, Ø ${eur(p.rev / p.count)}`).join('\n') : '- noch keine');

  const hm = heatmap();
  const slots = [];
  hm.cells.forEach((row, di) => row.forEach((v, b) => { if (v != null) slots.push({ v, label: `${DAYS[di]} ${b * 3}–${b * 3 + 3} Uhr` }); }));
  slots.sort((a, b) => b.v - a.v);
  if (slots.length) L.push('', 'Stärkste Zeitfenster bisher: ' + slots.slice(0, 5).map(s => `${s.label} ${Math.round(s.v)} € pro Stunde`).join('; '));

  if (posFresh()) {
    const near = nearby(5);
    if (near.length) L.push('', 'Nächste Halteplätze zu meinem Standort (Luftlinie):',
      near.map(x => `- ${x.p.name}, ${fmtDist(x.d)}${envLine(x.p) ? ' – Umfeld: ' + envLine(x.p) : ''}`).join('\n'));
  }
  if (HAS_UMFELD) {
    const top = potentialRanking(now, HP, 8);
    if (top.length) L.push('', 'Geschätztes Potenzial jetzt laut Kartendaten (grobe Schätzung aus dem Umfeld, keine Messung):',
      top.map(x => `- ${x.p.name}: ${envLine(x.p)}`).join('\n'));
  }
  L.push('', 'Meine Orte: ' + S.settings.places.join(', '));
  const adv = slotAdvice(now);
  L.push(`Allgemeiner Erfahrungswert der App für diese Uhrzeit: ${adv.title} – ${adv.places.join(', ')}. ${adv.text}`);
  L.push('', 'Frage: Wohin soll ich jetzt fahren?');
  return L.join('\n');
}

// Aktuelles Wetter für Köln (Open-Meteo, kostenlos, ohne Anmeldung). Fehlt es, geht es ohne weiter.
async function fetchWeather() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    const res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=50.94&longitude=6.96&current=temperature_2m,precipitation,weather_code&timezone=Europe%2FBerlin', { signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) return '';
    const c = (await res.json()).current;
    if (!c) return '';
    const code = c.weather_code;
    const sky = code === 0 ? 'klar' : code <= 3 ? 'bewölkt' : code <= 48 ? 'Nebel' : code <= 57 ? 'Nieselregen'
      : code <= 67 ? 'Regen' : code <= 77 ? 'Schnee' : code <= 82 ? 'Regenschauer' : code <= 86 ? 'Schneeschauer' : 'Gewitter';
    return `${Math.round(c.temperature_2m)} °C, ${sky}${c.precipitation > 0 ? `, ${String(c.precipitation).replace('.', ',')} mm Niederschlag` : ''}`;
  } catch (e) {
    return '';
  }
}

async function askAi() {
  if (ai.loading) return;
  const key = getAiKey();
  if (!key) return toast('Bitte zuerst den KI-Schlüssel eintragen');
  if (navigator.onLine === false) { ai = { loading: false, text: '', error: 'Kein Internet. Die Rangliste unten funktioniert auch ohne Netz.', t: 0, cost: null }; return render(); }
  ai = { loading: true, text: '', error: '', t: 0, cost: null };
  render();

  const fail = msg => { ai = { loading: false, text: '', error: msg, t: 0, cost: null }; if (!sheetOpen()) render(); };

  let Anthropic;
  try {
    Anthropic = (await import('./vendor/anthropic-sdk.js')).default;
  } catch (e) {
    return fail('Der KI-Baustein konnte nicht geladen werden. Bitte Internet prüfen und noch einmal versuchen.');
  }

  try {
    const now = Date.now();
    const weather = await fetchWeather();
    await loadRadar();
    // Der Schlüssel gehört dem Nutzer und liegt nur auf seinem Gerät; deshalb darf der Aufruf direkt aus der App kommen.
    const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 60000 });
    const model = aiModel();
    const response = await client.beta.messages.create({
      model: model.id,
      max_tokens: 4096,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',               // lehnt das Modell ab, versucht der Server es mit dem vorgesehenen Ersatzmodell
      output_config: { effort: 'low' },   // kurze Empfehlung: wenig Denkaufwand reicht und hält die Kosten klein
      system: aiSystemPrompt(),
      messages: [{ role: 'user', content: aiContext(now, weather) }]
    });
    if (response.stop_reason === 'refusal') return fail('Die KI hat diese Anfrage abgelehnt. Bitte später noch einmal versuchen.');
    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    if (!text) return fail(response.stop_reason === 'max_tokens' ? 'Die Antwort wurde abgeschnitten. Bitte noch einmal fragen.' : 'Die KI hat keine Antwort geliefert. Bitte noch einmal fragen.');
    const u = response.usage;
    const cost = u ? (u.input_tokens * model.input + u.output_tokens * model.output) / 1e6 : null;
    ai = { loading: false, text, error: '', t: now, cost };
    if (!sheetOpen()) render();
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) fail('Der KI-Schlüssel ist ungültig. Bitte unter „Mehr → Einstellungen“ prüfen.');
    else if (err instanceof Anthropic.PermissionDeniedError) fail('Der KI-Schlüssel hat keine Berechtigung für diese Anfrage.');
    else if (err instanceof Anthropic.RateLimitError) fail('Zu viele Anfragen in kurzer Zeit. Bitte eine Minute warten.');
    else if (err instanceof Anthropic.BadRequestError) fail('Die KI hat die Anfrage nicht angenommen. Häufigster Grund: kein Guthaben auf dem Anthropic-Konto.');
    else if (err instanceof Anthropic.APIConnectionError) fail('Keine Verbindung zur KI. Bitte Internet prüfen.');
    else if (err instanceof Anthropic.APIError) fail(`Die KI ist gerade nicht erreichbar (Fehler ${err.status || '?'}). Bitte später noch einmal versuchen.`);
    else fail('Unerwarteter Fehler bei der KI-Anfrage.');
  }
}

// Kostenloser Weg mit Claude-Abo: Frage samt Zahlen kopieren und in der Claude-App einfügen
async function copyForClaude() {
  const weather = await fetchWeather();
  await loadRadar();
  const text = aiSystemPrompt() + '\n\n' + aiContext(Date.now(), weather);
  try {
    await navigator.clipboard.writeText(text);
    toast('Kopiert – jetzt in der Claude-App einfügen');
  } catch (e) {   // Zwischenablage gesperrt: Text zum Markieren anzeigen
    openSheet(`<h2>Text für die Claude-App</h2>
      <p class="muted small">Alles markieren, kopieren und in der Claude-App einfügen.</p>
      <textarea readonly style="min-height:50vh">${esc(text)}</textarea>
      <button type="button" class="btn" data-act="sheetClose" style="margin-top:10px">Schließen</button>`);
  }
}

// Wo kommen Funk- und App-Aufträge her? Aus der Angabe „Wie kam die Fahrt?“ je Einstiegsort
function sourceCard() {
  const m = new Map();
  for (const r of S.rides) {
    if (!r.place) continue;
    const o = m.get(r.place) || { place: r.place, funk: 0, app: 0, stand: 0, n: 0 };
    o.n++;
    if (r.src === 'Funk') o.funk++; else if (r.src === 'App') o.app++; else if (r.src === 'Halteplatz') o.stand++;
    m.set(r.place, o);
  }
  const list = [...m.values()].sort((a, b) => (b.funk + b.app) - (a.funk + a.app) || b.n - a.n).slice(0, 10);
  if (!list.length) {
    return `<section class="card"><h2>Wo kommen Funk-Aufträge?</h2>
      <p class="muted">Noch keine Daten. Wähle beim Eintragen jeder Fahrt unter „Wie kam die Fahrt?“ aus, ob sie über Funk, App oder direkt am Halteplatz kam – dann siehst du hier, an welchem Platz welche Aufträge kommen.</p></section>`;
  }
  const zone = name => { const p = HP.find(x => x.name === name); return p && p.zone ? ` <span class="muted small">Zone ${p.zone}</span>` : ''; };
  return `<section class="card"><h2>Wo kommen Funk-Aufträge?</h2>
    <table class="t">
      <tr><th>Platz</th><th>Funk</th><th>App</th><th>Einsteiger</th><th>Alle</th></tr>
      ${list.map(o => `<tr><td>${esc(o.place)}${zone(o.place)}</td><td><b>${o.funk}</b></td><td>${o.app}</td><td>${o.stand}</td><td>${o.n}</td></tr>`).join('')}
    </table>
    <p class="muted small" style="margin-top:8px">Aus deinen eigenen Fahrten, sortiert nach Funk und App.</p>
  </section>`;
}

function aiCard() {
  const hasKey = !!getAiKey();
  let body;
  if (!hasKey) {
    // Ohne Schlüssel: kurz und ganz oben, damit man den Berater auf jedem Gerät sofort findet
    return `<section class="card hint">
      <h2>🤖 KI-Berater</h2>
      <p>Auf diesem Gerät noch nicht eingerichtet. Der Schlüssel gilt immer nur für ein Gerät.</p>
      <button class="btn primary" data-act="aiCopy">Kostenlos: Frage für die Claude-App kopieren</button>
      <button class="btn" data-act="settings" style="margin-top:10px">Eigenen KI-Schlüssel eintragen</button>
      <details class="tips-more"><summary>So bekommst du einen Schlüssel</summary>
        <ol class="tips">
          <li>Auf <b>platform.claude.com</b> ein Konto anlegen und etwas Guthaben aufladen.</li>
          <li>Dort einen „API Key“ erstellen und kopieren.</li>
          <li>Hier auf „Eigenen KI-Schlüssel eintragen“ tippen und einfügen.</li>
        </ol>
        <p class="muted small">Die KI bekommt Uhrzeit, Wetter und deine Zahlen je Halteplatz – keine Namen und keine Fahrgastdaten. Jede Frage kostet einen kleinen Betrag von deinem Anthropic-Guthaben.</p>
      </details>
    </section>`;
  } else if (ai.loading) {
    body = '<p>Die KI denkt nach … das dauert ein paar Sekunden.</p>';
  } else {
    const answer = ai.text ? `<div class="ai-answer">${ai.text.split(/\n+/).map(p => `<p>${esc(p)}</p>`).join('')}</div>
      <p class="muted small">Antwort von ${hhmm(ai.t)} Uhr${ai.cost != null ? ` · Kosten ungefähr ${ai.cost < 0.01 ? 'unter 1' : Math.round(ai.cost * 100)} US-Cent` : ''}</p>` : '';
    const error = ai.error ? `<p class="bad">${esc(ai.error)}</p>` : '';
    body = `${answer}${error}<button class="btn primary" data-act="aiAsk">${ai.text ? 'Neu fragen' : 'Wohin jetzt? KI fragen'}</button>`;
  }
  return `<section class="card hint">
    <h2>🤖 KI-Berater</h2>
    ${body}
    <button class="btn" data-act="aiCopy" style="margin-top:10px">Frage für die Claude-App kopieren (kostenlos mit Abo)</button>
    <p class="muted small" style="margin-top:10px">Die KI bekommt Uhrzeit, Wetter und deine Zahlen je Halteplatz – keine Namen und keine Fahrgastdaten. Hast du deinen Standort abgerufen, bekommt sie die Namen der nächsten Halteplätze, nicht deine genaue Position. Der Knopf „KI fragen“ kostet einen kleinen Betrag von deinem Anthropic-Guthaben (Modell: ${esc(aiModel().label)}).</p>
  </section>`;
}

/* ---------- Ansicht: Rechner (immer amtlicher Kölner Taxitarif) ---------- */

// Kölner Taxitarif (Rechtsverordnung, Fassung vom 02.04.2026). Am 01.03.2027 tritt die zweite,
// bereits beschlossene Stufe in Kraft – die App wechselt an dem Tag von selbst.
const KOELN_STEP = new Date(2027, 2, 1).getTime();
function tariff(now = Date.now()) {
  return now >= KOELN_STEP
    ? { base: 5.0, km: 3.0, waitMin: 0.6, large: 7 }
    : { base: 4.9, km: 2.9, waitMin: 0.6, large: 6 };
}

function farePrice(km, waitMin, large) {
  const t = tariff();
  return t.base + (large ? t.large : 0) + km * t.km + waitMin * t.waitMin;
}

// ---- Preis zum Ziel: Start (GPS oder Adresse) + Ziel -> Strecke -> Preis ----
// Adresssuche: Photon (OpenStreetMap, komoot). Route: OSRM. Beide nur auf Knopfdruck.
let route = { busy: false, err: '', from: null, to: null, alts: [], km: 0, min: 0, large: false, tt: null, onMap: false };

// Halteplatz-Namen (z. B. „Flughafen“, „Hauptbahnhof“) direkt erkennen, ohne Suche im Netz
function standByName(q) {
  const n = q.trim().toLowerCase();
  const p = HP.find(x => x.pos && x.name.toLowerCase() === n);
  return p ? { lat: p.pos[0], lon: p.pos[1], label: p.name + ' (Halteplatz)' } : null;
}

// Erst nur in Köln und Umgebung suchen (bis Bonn, Düsseldorf, Leverkusen, Solingen).
// Nur wenn dort nichts passt, deutschlandweit – das Ergebnis wird dann als „weit weg“ markiert.
const REGION_BBOX = '6.55,50.62,7.40,51.30';
async function photon(q, bbox) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  const res = await fetch('https://photon.komoot.io/api/?limit=4&lang=de&lat=50.94&lon=6.96' + (bbox ? '&bbox=' + bbox : '')
    + '&q=' + encodeURIComponent(q), { signal: ctl.signal });
  clearTimeout(timer);
  if (!res.ok) throw new Error('Die Adresssuche antwortet gerade nicht.');
  return (await res.json()).features || [];
}

async function searchPlace(q) {
  const own = standByName(q);
  if (own) return [own];
  let feats = await photon(q, REGION_BBOX), far = false;
  if (!feats.length) { feats = await photon(q, ''); far = true; }
  return feats.map(f => {
    const p = f.properties || {};
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const label = [p.name && p.name !== p.street ? p.name : '', street, [p.postcode, p.city || p.town || p.village].filter(Boolean).join(' '), p.district]
      .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
    return { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], label: label || q, far };
  });
}

async function routeBetween(a, b) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`, { signal: ctl.signal });
  clearTimeout(timer);
  const j = res.ok ? await res.json() : null;
  if (!j || j.code !== 'Ok' || !j.routes || !j.routes.length) throw new Error('Für diese Strecke wurde keine Route gefunden.');
  return { km: j.routes[0].distance / 1000, min: j.routes[0].duration / 60 };
}

function routeResultHtml() {
  if (route.busy) return '<p class="muted center">Wird berechnet …</p>';
  if (route.err) return `<p class="bad">${esc(route.err)}</p>`;
  if (!route.to) return '';
  const tt = route.tt, wait = tt && tt.delay >= 2 ? tt.delay : 0;   // 1 Minute ist kein Stau
  const p = farePrice(route.km, wait, route.large);
  const alts = route.alts.length ? `<p class="muted small">Nicht das richtige Ziel? ${route.alts.map((a, i) =>
    `<button type="button" class="linkbtn" data-act="routePick" data-i="${i}">${esc(a.label)}</button>`).join(' · ')}</p>` : '';
  const farWarn = route.to.far || route.from.far
    ? '<p class="bad">Achtung: In Köln und Umgebung nichts gefunden – das Ergebnis liegt weit weg. Bitte prüfen, ob das wirklich das Ziel ist.</p>' : '';
  const km = route.km.toFixed(1).replace('.', ',');
  const plus = `Mit 10 Min Stau: ${eur(farePrice(route.km, 10, route.large))} · mit 20 Min: ${eur(farePrice(route.km, 20, route.large))}`;
  let mid;
  if (tt) {
    const [cls, head] = routeHead(tt), jams = routeJams(tt);
    mid = `<p class="center">${km} km · jetzt ${Math.round(route.min)} Min Fahrt</p>
    <p class="j-eta center ${cls}">${head}</p>
    ${jams.length ? `<ul class="rt-jams">${jams.slice(0, 5).map(x => `<li><b>${esc(x.street || x.word)}</b><span>${esc(jamSub(x))}</span></li>`).join('')}</ul>` : ''}
    ${jams.length > 5 ? `<p class="muted small">… und ${jams.length - 5} weitere kurze Stellen.</p>` : ''}
    <p class="muted small center" style="margin-top:8px">${wait ? `Preis mit ${wait} Min Zeitverlust gerechnet. Bei freier Straße: ${eur(farePrice(route.km, 0, route.large))}` : plus}</p>
    <p class="muted small center">Schnellster Weg mit dem Verkehr von ${hhmm(tt.at)} Uhr · <button type="button" class="linkbtn" data-act="routeAgain">neu prüfen</button></p>`;
  } else {
    mid = `<p class="center">${km} km · ca. ${Math.round(route.min)} Min Fahrzeit</p>
    <p class="muted small center">Ohne Verkehr gerechnet – die Stau-Prüfung ist gerade nicht erreichbar. <button type="button" class="linkbtn" data-act="routeAgain">Noch einmal versuchen</button></p>
    <p class="muted small center">${plus}</p>`;
  }
  const nav = mapsDir(route.to.lat, route.to.lon) + (route.from.mine ? '' : `&amp;origin=${route.from.lat},${route.from.lon}`);
  return `${farWarn}<div class="result">${eur(p)}</div>
    ${mid}
    <div class="row" style="margin-top:10px"><a class="btn primary" href="${nav}" target="_blank" rel="noopener">🧭 Hinfahren</a>
      ${tt ? '<button type="button" class="btn" data-act="routeMap">🗺️ Auf der Karte</button>' : ''}</div>
    <p class="muted small" style="margin-top:10px">Von: ${esc(route.from.label)}<br>Nach: ${esc(route.to.label)}</p>
    ${alts}
    ${route.km > 35 ? '<p class="small">Hinweis: Liegt das Ziel außerhalb des Pflichtfahrgebiets, musst du den Fahrpreis vorher mit dem Fahrgast vereinbaren.</p>' : ''}`;
}

function updateRoute() { const el = $('#routeOut'); if (el) el.innerHTML = routeResultHtml(); }

// Strecke holen: zuerst mit echtem Verkehr (TomTom), sonst ohne Verkehr (OpenStreetMap)
async function routeLoad(from, to) {
  const tt = await ttRoute(from, to);
  if (tt) return { km: tt.km, min: tt.min, tt };
  const r = await routeBetween(from, to);
  return { km: r.km, min: r.min, tt: null };
}

// Bei eingeschalteter Sprachansage: das Ergebnis kurz vorlesen
function routeSay() {
  const tt = route.tt;
  if (!tt) return;
  const mins = n => n === 1 ? 'eine Minute' : n + ' Minuten';
  const jams = routeJams(tt), n = jams.length;
  const way = n ? `${n === 1 ? 'Ein Stau' : n + ' Staus'} auf dem Weg${jams[0].street ? ', ' + jams[0].street : ''}.${tt.delay >= 2 ? ' ' + mins(tt.delay) + ' länger.' : ''}`
    : tt.delay >= 2 ? `Zäher Verkehr, ${mins(tt.delay)} länger.` : 'Kein Stau auf dem Weg.';
  speak(`${mins(Math.round(route.min))} Fahrt. ${way}`);
}

async function calcRoute(f) {
  const fromQ = f.from.value.trim(), toQ = f.to.value.trim();
  route.large = f.large.checked;
  if (!toQ) { f.to.focus(); return toast('Bitte ein Ziel eingeben'); }
  route = Object.assign(route, { busy: true, err: '', to: null, alts: [], tt: null, onMap: false });
  updateRoute();
  try {
    let from;
    if (fromQ) {
      const r = await searchPlace(fromQ);
      if (!r.length) throw new Error('Start nicht gefunden. Bitte genauer eingeben (Straße, Hausnummer, Stadtteil).');
      from = r[0];
    } else {
      const me = posFresh() ? myPos : await locate();
      from = { lat: me.lat, lon: me.lon, mine: true, label: 'Mein Standort' + (here.label ? ' (' + here.label + ')' : '') };
    }
    const hits = await searchPlace(toQ);
    if (!hits.length) throw new Error('Ziel nicht gefunden. Bitte genauer eingeben (Straße, Hausnummer, Stadtteil).');
    const r = await routeLoad(from, hits[0]);
    route = Object.assign(route, { busy: false, from, to: hits[0], alts: hits.slice(1) }, r);
    routeSay();
  } catch (e) {
    route = Object.assign(route, { busy: false, err: e.name === 'AbortError' ? 'Keine Antwort – bitte Internet prüfen.' : e.message });
  }
  updateRoute();
}

// „neu prüfen“: gleiche Strecke, Verkehr von jetzt. Beim eigenen Standort wird der Standort neu geholt.
async function refreshRoute() {
  if (!route.to || !route.from || route.busy) return;
  let from = route.from;
  route = Object.assign(route, { busy: true, err: '' });
  updateRoute();
  try {
    if (from.mine) {
      const me = await locate().catch(() => (posFresh() ? myPos : null));
      if (me) from = Object.assign({}, from, { lat: me.lat, lon: me.lon });
    }
    const r = await routeLoad(from, route.to);
    route = Object.assign(route, { busy: false, from, onMap: false }, r);
    routeSay();
  } catch (e) {
    route = Object.assign(route, { busy: false, err: e.name === 'AbortError' ? 'Keine Antwort – bitte Internet prüfen.' : e.message });
  }
  updateRoute();
}

async function pickRouteAlt(i) {
  const alt = route.alts[i];
  if (!alt || !route.from) return;
  const rest = route.alts.filter((_, j) => j !== i).concat(route.to);
  route = Object.assign(route, { busy: true, err: '', onMap: false });
  updateRoute();
  try {
    const r = await routeLoad(route.from, alt);
    route = Object.assign(route, { busy: false, to: alt, alts: rest }, r);
  } catch (e) { route = Object.assign(route, { busy: false, err: e.message }); }
  updateRoute();
}

// ---- Eigener Standort im Rechner: beim Öffnen holen und als Adresse anzeigen ----
let here = { busy: false, err: '', label: '', stand: '', t: 0 };

async function reverseLabel(lat, lon) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch(`https://photon.komoot.io/reverse?lang=de&lat=${lat}&lon=${lon}`, { signal: ctl.signal });
    clearTimeout(timer);
    const p = res.ok ? (((await res.json()).features || [])[0] || {}).properties : null;
    if (!p) return '';
    return [[p.street, p.housenumber].filter(Boolean).join(' ') || p.name, p.district || p.locality || p.city].filter(Boolean).join(', ');
  } catch (e) { return ''; }
}

function hereHtml() {
  if (here.busy) return '📍 Standort wird ermittelt …';
  if (here.err) return `<span class="bad">📍 ${esc(here.err)}</span>`;
  if (!myPos) return '📍 Standort noch nicht ermittelt';
  return `📍 <b>${esc(here.label || 'Standort gefunden')}</b>${here.stand ? `<br><span class="muted small">Nächster Halteplatz: ${esc(here.stand)}</span>` : ''}`;
}

function updateHere() { const el = $('#hereOut'); if (el) el.innerHTML = hereHtml(); }

async function locateHere(force) {
  if (here.busy || (!force && posFresh() && here.label && Date.now() - here.t < 2 * 60000)) return updateHere();
  here = { busy: true, err: '', label: '', stand: '', t: 0 };
  updateHere();
  try {
    await locate();
    const near = nearby(1)[0];
    here = { busy: false, err: '', label: await reverseLabel(myPos.lat, myPos.lon), stand: near ? `${near.p.name} (${fmtDist(near.d)})` : '', t: Date.now() };
  } catch (e) {
    here = { busy: false, err: e.message, label: '', stand: '', t: 0 };
  }
  updateHere();
}

/* ---------- Uber-Preis-Check ---------- */

// Die App liest nichts bei Uber aus. Der Knopf öffnet nur die Uber-App mit einer festen Strecke
// (offizieller Link von Uber); den Preis siehst du dort selbst und trägst ihn hier ein.
// km = schnellste Strecke laut Routenplaner (OSRM), fest hinterlegt.
const UBER_ROUTES = [
  { id: 'hbf-cgn', von: 'Hauptbahnhof', nach: 'Flughafen', km: 16.8 },
  { id: 'arena-rud', von: 'Lanxess Arena', nach: 'Rudolfplatz', km: 3.6 },
  { id: 'rud-hbf', von: 'Rudolfplatz', nach: 'Hauptbahnhof', km: 1.7 }
];
let uberSel = UBER_ROUTES[0].id;
const uberRoute = id => UBER_ROUTES.find(r => r.id === id) || UBER_ROUTES[0];
const median = a => { const v = [...a].sort((x, y) => x - y), m = v.length >> 1; return v.length ? (v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) : 0; };

function uberLink(r) {
  const a = hpByName(r.von), b = hpByName(r.nach);
  if (!a || !b) return '';
  const p = (k, pos, name) => `${k}%5Blatitude%5D=${pos[0]}&amp;${k}%5Blongitude%5D=${pos[1]}&amp;${k}%5Bnickname%5D=${encodeURIComponent(name)}`;
  return `https://m.uber.com/ul/?action=setPickup&amp;${p('pickup', a.pos, r.von)}&amp;${p('dropoff', b.pos, r.nach)}`;
}

// Einschätzung: Was verlangt Uber auf dieser Strecke sonst? (Mittelwert deiner anderen Einträge, ab 3 Stück)
function uberJudge(e) {
  const others = S.uber.filter(x => x.route === e.route && x.id !== e.id).map(x => x.price);
  const base = others.length >= 3 ? median(others) : 0;
  const rel = base ? e.price / base : 0;
  return { taxi: farePrice(uberRoute(e.route).km, 0, false), base, rel, n: others.length,
    lvl: !base ? 'neu' : rel >= 1.25 ? 'hoch' : rel <= 0.9 ? 'ruhig' : 'normal' };
}

function uberBoxHtml() {
  const r = uberRoute(uberSel);
  const link = uberLink(r);
  const taxi = farePrice(r.km, 0, false);
  const list = S.uber.filter(x => x.route === r.id).sort((a, b) => b.t - a.t);
  const now = Date.now();
  let verdict = '';
  if (list[0]) {
    const e = list[0], j = uberJudge(e);
    const txt = {
      hoch: `🔥 <b>Uber ist ${Math.round((j.rel - 1) * 100)} % teurer als sonst</b> (üblich: ${eur(j.base)}). Viel Nachfrage – jetzt lohnen sich Innenstadt und Bahnhöfe.`,
      normal: `Uber-Preis wie üblich (sonst ${eur(j.base)}). Normale Nachfrage.`,
      ruhig: `Uber ist billiger als sonst (üblich: ${eur(j.base)}). Eher ruhig.`,
      neu: `Noch ${3 - j.n} ${3 - j.n === 1 ? 'Eintrag' : 'Einträge'} auf dieser Strecke, dann erkennt die App, ob Uber teurer ist als sonst.`
    }[j.lvl];
    const vsTaxi = e.price >= taxi ? `Uber ist damit teurer als das Taxi (ca. ${eur(taxi)}).`
      : `Das Taxi kostet ca. ${eur(taxi)} – Uber ist ${Math.round((1 - e.price / taxi) * 100)} % billiger.`;
    verdict = `<div class="peak uber-${j.lvl}">
      <div><b>${sameDay(e.t, now) ? '' : dm(e.t) + ' '}${hhmm(e.t)} Uhr: Uber ${eur(e.price)}</b>${now - e.t > 30 * 60000 ? ' <span class="muted small">(älter als 30 Min)</span>' : ''}</div>
      <div>${txt}</div><div class="muted small">${vsTaxi}</div></div>`;
  }
  return `<div class="chips">${UBER_ROUTES.map(x => `<label class="chip"><input type="radio" name="uberRoute" value="${x.id}" ${x.id === r.id ? 'checked' : ''}><span>${esc(x.von)} → ${esc(x.nach)}</span></label>`).join('')}</div>
    <p>Taxi nach Tarif: <b>ca. ${eur(taxi)}</b> <span class="muted small">(${String(r.km).replace('.', ',')} km, ohne Wartezeit)</span></p>
    ${link ? `<a class="btn" href="${link}" target="_blank" rel="noopener">Uber öffnen und Preis ansehen ↗</a>` : ''}
    <form data-form="uber" autocomplete="off" style="margin-top:12px">
      <label class="f"><span>Uber-Preis in Euro (der günstigste, meist „UberX“)</span>
        <input name="price" type="text" inputmode="decimal" placeholder="0,00" required></label>
      <button type="submit" class="btn primary">Preis speichern</button>
    </form>
    ${verdict}
    ${list.length ? `<details class="tips-more"><summary>Deine Einträge auf dieser Strecke (${list.length})</summary><ul class="list">${list.slice(0, 12).map(e => `<li>
        <div class="grow">${DAYS[dow(e.t)]} ${dm(e.t)} ${hhmm(e.t)} Uhr</div><div class="amt">${eur(e.price)}</div>
        <button class="x" data-act="uberDel" data-id="${e.id}" aria-label="Eintrag löschen">✕</button></li>`).join('')}</ul></details>` : ''}`;
}

function uberCard() {
  return `<section class="card">
      <h2>🚕 Uber-Preis-Check</h2>
      <p class="muted small">Zieht Uber die Preise hoch, ist viel los – dann kommen mehr Leute zum Taxi. So geht es: Strecke wählen, Uber öffnen, Preis ablesen, hier eintragen. Bitte nur im Stand.</p>
      <div id="uberBox">${uberBoxHtml()}</div>
      <p class="muted small" style="margin-top:10px">Die App liest nichts bei Uber aus – du schaust selbst nach. Deine Einträge bleiben auf diesem Gerät.</p>
    </section>`;
}
function updateUber() { const el = $('#uberBox'); if (el) el.innerHTML = uberBoxHtml(); }

// ---- Radar: Was verlangt Uber gerade? Zeigt deinen letzten eigenen Check ----
let uberPending = null;   // { route, t } – du bist gerade zu Uber gewechselt; beim Zurückkommen fragt die App nach dem Preis

// Die Strecke, die du am häufigsten prüfst (sonst die erste)
function uberMainRoute() {
  const n = id => S.uber.filter(x => x.route === id).length;
  return [...UBER_ROUTES].sort((a, b) => n(b.id) - n(a.id))[0];
}

function uberRadarCard(now) {
  const e = [...S.uber].sort((a, b) => b.t - a.t)[0];
  const r = e ? uberRoute(e.route) : uberMainRoute();
  const link = uberLink(r);
  const strecke = `${r.von} → ${r.nach}`;
  let cls = '', head, sub;
  if (!e) {
    head = '🚕 Uber-Preise: noch nicht geprüft';
    sub = 'Tippe auf „Uber prüfen“, lies den Preis ab und trag ihn ein. So siehst du, ob gerade viel los ist.';
  } else {
    const j = uberJudge(e), min = Math.round((now - e.t) / 60000);
    const ago = min < 1 ? 'gerade eben' : min < 60 ? `vor ${min} Min` : min < 1440 ? `vor ${Math.round(min / 60)} Std` : `am ${dm(e.t)}`;
    if (min > 30) {
      cls = 'old';
      head = '🚕 Uber-Preis ist alt – neu prüfen?';
      sub = `Zuletzt ${ago}: ${eur(e.price)} (${strecke})${j.lvl === 'hoch' ? ' – da waren die Preise erhöht' : j.lvl === 'normal' ? ' – da war der Preis normal' : ''}`;
    } else {
      if (j.lvl === 'hoch') cls = 'hot';
      head = { hoch: `🔥 Uber hat die Preise erhöht (+${Math.round((j.rel - 1) * 100)} %)`, normal: '🚕 Uber nimmt normale Preise',
        ruhig: '🚕 Uber ist billiger als sonst', neu: `🚕 Uber: ${eur(e.price)}` }[j.lvl];
      sub = `${strecke}: ${eur(e.price)}${j.base ? ` (üblich ${eur(j.base)})` : ''} · geprüft ${ago}`
        + (j.lvl === 'hoch' ? ' · Viel Nachfrage: Innenstadt und Bahnhöfe lohnen sich.' : '')
        + (j.lvl === 'neu' ? ` · Noch ${3 - j.n} ${3 - j.n === 1 ? 'Eintrag' : 'Einträge'}, dann erkennt die App, ob das teuer ist.` : '');
    }
  }
  return `<section class="card radar uberline ${cls}">
    <div class="ul-head">${esc(head)}</div>
    <div class="sub">${esc(sub)}</div>
    <div class="row" style="margin-top:10px">
      ${link ? `<a class="btn primary" href="${link}" target="_blank" rel="noopener" data-act="uberGo" data-route="${r.id}">Uber prüfen ↗</a>` : ''}
      <button type="button" class="btn" data-act="uberAsk" data-route="${r.id}">Preis eintragen</button>
    </div>
  </section>`;
}

function uberSheet(routeId) {
  const r = uberRoute(routeId);
  uberSel = r.id;
  openSheet(`<h2>Welchen Preis zeigt Uber?</h2>
    <p>${esc(r.von)} → ${esc(r.nach)}</p>
    <form data-form="uber" autocomplete="off">
      <label class="f"><span>Uber-Preis in Euro (der günstigste, meist „UberX“)</span>
        <input class="money" name="price" type="text" inputmode="decimal" placeholder="0,00" autofocus required></label>
      <div class="row">
        <button type="button" class="btn ghost" data-act="sheetClose">Abbrechen</button>
        <button type="submit" class="btn primary">Speichern</button>
      </div>
    </form>`);
}

// Coach: Wann ist Uber teurer als sonst? (erst ab 6 vergleichbaren Einträgen)
function uberCoachCard(now) {
  const rows = S.uber.map(e => ({ e, j: uberJudge(e) })).filter(x => x.j.base);
  if (rows.length < 6) return '';
  const cell = (wk, f) => {
    const g = rows.filter(x => isWeekendT(x.e.t) === wk && inWin(x.e.t, f));
    if (!g.length) return '<td><span class="muted">–</span></td>';
    const pct = Math.round((g.reduce((a, x) => a + x.j.rel, 0) / g.length - 1) * 100);
    const cur = isWeekendT(now) === wk && inWin(now, f);
    return `<td class="${cur ? 'cur' : ''}"><b class="${pct >= 25 ? 'bad' : ''}">${pct > 0 ? '+' : ''}${pct} %</b> <span class="muted small">(${g.length})</span></td>`;
  };
  return `<section class="card">
    <h2>🚕 Wann ist Uber teuer?</h2>
    <p class="muted small">Aus deinen eigenen Uber-Preis-Checks: Abweichung vom üblichen Preis. Hohe Werte = viel Nachfrage.</p>
    <table class="t plan"><tr><th></th><th>Werktag</th><th>Wochenende</th></tr>
      ${PLAN_FENSTER.map(f => `<tr><td>${f[0]}<br><span class="muted small">${f[1]}–${f[2]} Uhr</span></td>${cell(false, f)}${cell(true, f)}</tr>`).join('')}
    </table>
  </section>`;
}

function viewCalc() {
  const t = tariff();
  return `<section class="card">
      <h2>Preis und Stau zum Ziel</h2>
      <div class="here"><div id="hereOut" class="grow">${hereHtml()}</div>
        <button type="button" class="btn route" data-act="hereAgain" aria-label="Standort neu ermitteln">↻</button></div>
      <form data-form="route" autocomplete="off">
        <label class="f"><span>Start – leer lassen = mein Standort (oben)</span><input name="from" type="text" placeholder="📍 Mein Standort"></label>
        <label class="f"><span>Ziel – Adresse, Ort oder Halteplatz</span><input name="to" type="text" placeholder="z. B. Aachener Str. 703 oder Flughafen"></label>
        <label class="check"><input type="checkbox" name="large" ${route.large ? 'checked' : ''}><span>Großraum (+ ${eur(t.large)})</span></label>
        <button type="submit" class="btn primary">Preis und Stau prüfen</button>
      </form>
      <div id="routeOut" style="margin-top:12px">${routeResultHtml()}</div>
      <p class="muted small">Schätzung nach Kölner Tarif auf dem schnellsten Weg mit dem Verkehr von jetzt. Es gilt der Taxameter. Dein Standort, Start und Ziel werden zur Berechnung an Kartendienste (OpenStreetMap, TomTom) geschickt. Die App speichert sie nicht.</p>
    </section>
    ${uberCard()}
    <section class="card">
      <h2>Nach Kilometern</h2>
      <label class="f"><span>Strecke in Kilometern</span><input id="calcKm" type="text" inputmode="decimal" placeholder="z. B. 12,5"></label>
      <label class="f"><span>Wartezeit / Stau in Minuten</span><input id="calcWait" type="text" inputmode="decimal" placeholder="0"></label>
      <label class="check"><input type="checkbox" id="calcLarge"><span>Großraum (+ ${eur(t.large)})</span></label>
      <div class="result" id="calcOut">${eur(t.base)}</div>
    </section>
    <section class="card">
      <table class="t">
        <tr><td>Start</td><td>${eur(t.base)}</td></tr>
        <tr><td>Pro Kilometer</td><td>${eur(t.km)}</td></tr>
        <tr><td>Pro Minute Stau / Warten</td><td>${eur(t.waitMin)}</td></tr>
        <tr><td>Großraum zum Start</td><td>+ ${eur(t.large)}</td></tr>
      </table>
      <p class="muted small" style="margin-top:8px">Kölner Taxitarif. ${Date.now() < KOELN_STEP ? 'Ab 1. März 2027 gilt der neue Tarif (5,00 € Start, 3,00 € pro km, Großraum 7,00 €) – die App stellt dann von selbst um.' : 'Tarif seit 1. März 2027.'}</p>
    </section>`;
}

function updateCalc() {
  const out = $('#calcOut');
  if (!out) return;
  out.textContent = eur(farePrice(Math.max(0, num($('#calcKm').value)), Math.max(0, num($('#calcWait').value)), $('#calcLarge').checked));
}

/* ---------- Ansicht: Mehr ---------- */

const PHRASES = [
  ['Where would you like to go?', 'Wohin möchten Sie?'],
  ['Do you have the address?', 'Haben Sie die Adresse?'],
  ['Shall I help you with your luggage?', 'Soll ich Ihnen mit dem Gepäck helfen?'],
  ['It takes about 15 minutes.', 'Es dauert ungefähr 15 Minuten.'],
  ['Cash or card?', 'Bar oder mit Karte?'],
  ['That is 24 euros, please.', 'Das macht 24 Euro, bitte.'],
  ['Would you like a receipt?', 'Möchten Sie eine Quittung?'],
  ['Have a nice day!', 'Einen schönen Tag noch!']
];

function viewMore() {
  return `<section class="card">
      <h2>Einstellungen</h2>
      <table class="t">
        <tr><td>Tagesziel</td><td>${eur(S.settings.goal)}</td></tr>
        <tr><td>Meine Orte</td><td>${S.settings.places.length}</td></tr>
      </table>
      <button class="btn" data-act="settings" style="margin-top:10px">Einstellungen ändern</button>
    </section>
    ${checklistCard()}
    <section class="card">
      <h2>Englisch für Fahrgäste</h2>
      ${PHRASES.map(p => `<div class="phrase"><b>${esc(p[0])}</b><span class="muted small">${esc(p[1])}</span></div>`).join('')}
    </section>
    <section class="card stack">
      <h2>Meine Daten</h2>
      <p class="muted small">Alle Daten liegen nur auf diesem Gerät. Die App erinnert dich jede Woche an eine Sicherung. Die App ist dein persönliches Notizbuch und ersetzt nicht den Taxameter oder die Aufzeichnungen deines Betriebs.</p>
      <p class="small">Letzte Sicherung: <b>${backupAgo()}</b></p>
      <button class="btn primary" data-act="backupNow">💾 Jetzt sichern (iCloud / Dateien)</button>
      <button class="btn" data-act="importJson">Sicherung laden</button>
      <button class="btn" data-act="exportCsv">Fahrten als Tabelle speichern (CSV)</button>
      <input type="file" id="importFile" accept="application/json,.json" hidden>
      <button class="btn danger" data-act="wipe">Alle Daten löschen</button>
    </section>`;
}

function settingsForm() {
  const s = S.settings;
  const v = n => String(n).replace('.', ',');
  return `<h2>Einstellungen</h2>
    <form data-form="settings" autocomplete="off">
      <label class="f"><span>Tagesziel Umsatz in Euro (0 = kein Ziel)</span><input name="goal" type="text" inputmode="decimal" value="${v(s.goal)}"></label>
      <label class="f"><span>Meine Orte – einer pro Zeile</span><textarea name="places">${esc(s.places.join('\n'))}</textarea></label>
      <h3>KI-Berater</h3>
      <label class="f"><span>KI-Schlüssel von Anthropic (${getAiKey() ? 'ist gespeichert – leer lassen, um ihn zu behalten' : 'noch keiner gespeichert'})</span>
        <input name="aikey" type="password" autocomplete="off" placeholder="sk-ant-…"></label>
      <p class="muted small">Der Schlüssel bleibt nur auf diesem Gerät. Er steht nicht im Programm und nicht in der Sicherung.</p>
      <span class="muted small">KI-Modell – Haiku kostet nach Listenpreis etwa ein Vierzigstel von Opus</span>
      <div class="chips">${Object.keys(AI_MODELS).map(k => `<label class="chip"><input type="radio" name="aimodel" value="${k}" ${aiModel() === AI_MODELS[k] ? 'checked' : ''}><span>${AI_MODELS[k].label}</span></label>`).join('')}</div>
      ${getAiKey() ? '<button type="button" class="btn danger" data-act="aiKeyDel" style="margin-bottom:12px">KI-Schlüssel löschen</button>' : ''}
      <div class="row">
        <button type="button" class="btn ghost" data-act="sheetClose">Abbrechen</button>
        <button type="submit" class="btn primary">Speichern</button>
      </div>
    </form>`;
}

/* ---------- Export / Import ---------- */

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Sicherung: auf dem iPhone über das Teilen-Menü („In Dateien sichern“ → iCloud Drive),
// sonst als Download. Die Datei geht nirgendwohin außer dorthin, wo du sie ablegst.
const BACKUP_DAYS = 7;

async function backupNow() {
  const name = 'taxi-coach-sicherung-' + dayKey(Date.now()) + '.json';
  const text = JSON.stringify(Object.assign({}, S, { backupAt: Date.now() }));
  const done = () => { S.backupAt = Date.now(); save(); render(); toast('Sicherung erstellt'); };
  let file = null;
  try { file = new File([text], name, { type: 'application/json' }); } catch (e) { /* alte Browser ohne File */ }
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Taxi Coach Sicherung' });
      return done();
    } catch (e) {
      if (e && e.name === 'AbortError') return toast('Sicherung abgebrochen');
      // Teilen klappt nicht: auf Download ausweichen
    }
  }
  download(name, text, 'application/json');
  done();
}

function backupDue(now = Date.now()) {
  if (!S.rides.length && !S.shifts.length) return false;   // noch nichts zu sichern
  return !S.backupAt || now - S.backupAt > BACKUP_DAYS * 864e5;
}

function backupAgo(now = Date.now()) {
  if (!S.backupAt) return 'noch nie';
  const days = Math.floor((now - S.backupAt) / 864e5);
  return days === 0 ? 'heute' : days === 1 ? 'gestern' : `vor ${days} Tagen (${dm(S.backupAt)})`;
}

function backupCard(now = Date.now()) {
  if (!backupDue(now)) return '';
  return `<section class="card hint warn">
    <h2>💾 Sicherung fällig</h2>
    <p class="small">Letzte Sicherung: <b>${backupAgo(now)}</b>. ${S.rides.length === 1 ? 'Deine Fahrt liegt' : `Deine ${S.rides.length} Fahrten liegen`} nur auf diesem Handy.</p>
    <p class="muted small">Tippe auf „Jetzt sichern“, dann „In Dateien sichern“ → iCloud Drive.</p>
    <button class="btn primary" data-act="backupNow">💾 Jetzt sichern</button>
  </section>`;
}

function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // keine Formeln in Excel auslösen
  return '"' + s.replace(/"/g, '""') + '"';
}

function exportCsv() {
  const de = n => (n || 0).toFixed(2).replace('.', ',');
  const rows = [['Datum', 'Uhrzeit', 'Fahrpreis', 'Trinkgeld', 'Zahlart', 'Einstieg', 'Quelle', 'Wartezeit Min', 'Fahrzeit Min']];
  S.rides.slice().sort((a, b) => a.t - b.t).forEach(r =>
    rows.push([dayKey(r.t).split('-').reverse().join('.'), hhmm(r.t), de(r.amount), de(r.tip), r.pay, r.place, r.src,
      r.wait == null ? '' : r.wait, r.dur == null ? '' : r.dur]));
  download('taxi-fahrten-' + dayKey(Date.now()) + '.csv', '﻿' + rows.map(r => r.map(csvCell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}

/* ---------- Ansicht: Woche – wo sammeln sich in den nächsten Tagen Menschen? ---------- */

let week = { days: 3, showM: false, wx: null, wxAt: 0, open: '' };

// Die nächsten Taxistände zu einem Ort (Luftlinie)
function standsNear(lat, lon, n = 4) {
  return HP.filter(p => p.pos).map(p => ({ p, d: distM([lat, lon], p.pos) })).sort((a, b) => a.d - b.d).slice(0, n);
}

const mapsDir = (lat, lon) => `https://www.google.com/maps/dir/?api=1&amp;destination=${lat},${lon}`;

// Aufgeklappte Liste unter einer Veranstaltung
function nearHtml(lat, lon, ab) {
  const me = posFresh() ? [myPos.lat, myPos.lon] : null;
  return `<div class="near">
    <div class="muted small">Taxistände in der Nähe${ab ? ` – am besten ab ${ab} dort sein` : ''}:</div>
    <ul class="list">${standsNear(lat, lon).map((x, i) => `<li>
      <span class="rank">${i + 1}</span>
      <div class="grow"><div><b>${esc(x.p.name)}</b> <span class="muted small">${fmtDist(x.d)}</span></div>
        <div class="sub">${esc(x.p.lage)}${x.p.note ? ' · nur ' + esc(x.p.note) : ''}${x.p.hrs ? ' · nur ' + esc(x.p.hrs) + ' Uhr' : ''}${me ? ' · von dir ' + fmtDist(distM(me, x.p.pos)) : ''}</div></div>
      <a class="btn route" href="${mapsDir(x.p.pos[0], x.p.pos[1])}" target="_blank" rel="noopener">Route</a></li>`).join('')}</ul>
  </div>`;
}
const GROESSE = { XL: 'Riesig', L: 'Groß', M: 'Mittel' };

// Feiertage in NRW (fest und von Ostern abhängig)
function holidayName(t) {
  const d = new Date(t), y = d.getFullYear(), k = `${d.getMonth() + 1}-${d.getDate()}`;
  const fixed = { '1-1': 'Neujahr', '5-1': 'Tag der Arbeit', '10-3': 'Tag der Deutschen Einheit', '11-1': 'Allerheiligen',
    '12-24': 'Heiligabend', '12-25': '1. Weihnachtstag', '12-26': '2. Weihnachtstag', '12-31': 'Silvester' };
  if (fixed[k]) return fixed[k];
  const e = easter(y), diff = Math.round((new Date(y, d.getMonth(), d.getDate()) - new Date(e.getFullYear(), e.getMonth(), e.getDate())) / 864e5);
  return { '-2': 'Karfreitag', '0': 'Ostersonntag', '1': 'Ostermontag', '39': 'Christi Himmelfahrt',
    '49': 'Pfingstsonntag', '50': 'Pfingstmontag', '60': 'Fronleichnam',
    '-52': 'Weiberfastnacht', '-49': 'Karnevalssonntag', '-48': 'Rosenmontag' }[String(diff)] || '';
}

async function loadWeekWeather() {
  if (week.wx && Date.now() - week.wxAt < 3 * 36e5) return;
  try {
    const res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=50.94&longitude=6.96&daily=precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min&forecast_days=8&timezone=Europe%2FBerlin');
    if (!res.ok) return;
    const d = (await res.json()).daily;
    week.wx = {};
    d.time.forEach((t, i) => { week.wx[t] = { rain: d.precipitation_sum[i], prob: d.precipitation_probability_max[i], max: d.temperature_2m_max[i], min: d.temperature_2m_min[i] }; });
    week.wxAt = Date.now();
  } catch (e) { /* ohne Netz kein Wetter */ }
}

function viewWeek() {
  const now = Date.now();
  const d = radar.data;
  const evs = d && Array.isArray(d.veranstaltungen) ? d.veranstaltungen.filter(e => !e.abgesagt) : [];
  const fairs = d && Array.isArray(d.messen) ? d.messen : [];
  const days = [];
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  for (let i = 0; i < week.days; i++) {
    const day = new Date(t0); day.setDate(t0.getDate() + i);
    const a = day.getTime(), b = a + 864e5;
    const all = evs.map(e => ({ e, start: parseLocal(e.beginn) })).filter(x => x.start >= a && x.start < b)
      .map(x => Object.assign(x, { end: x.start + (x.e.dauer || 165) * 60000 }));
    // Vorbei = mehr als 40 Minuten nach dem Ende (dann sind die Fahrgäste weg)
    const list = all.filter(x => x.end + 40 * 60000 > now);
    const past = all.length - list.length;
    const big = list.filter(x => (x.e.groesse || 'XL') !== 'M');
    const shown = week.showM ? list : big;
    const messen = fairs.filter(m => parseLocal(m.von) <= a && parseLocal(m.bis) >= a);
    days.push({ a, list, big, shown, messen, past, wx: week.wx && week.wx[dayKey(a)], holiday: holidayName(a), season: seasonHint(a + 12 * 36e5) });
  }

  const head = (x, i) => {
    const date = new Date(x.a);
    const name = i === 0 ? 'Heute' : i === 1 ? 'Morgen' : DAYS_LONG[dow(x.a)];
    const w = x.wx ? ` · ${Math.round(x.wx.max)}°${x.wx.rain >= 1 ? ` · 🌧️ ${String(Math.round(x.wx.rain * 10) / 10).replace('.', ',')} mm` : x.wx.prob >= 50 ? ' · 🌦️' : ''}` : '';
    return `<h2>${name}, ${pad(date.getDate())}.${pad(date.getMonth() + 1)}.<span class="muted small" style="font-weight:400">${w}</span></h2>`;
  };

  // Schlusszeiten der großen Ereignisse: wann und wo die meisten Fahrgäste gleichzeitig rauskommen
  const peaks = x => {
    const ends = x.big.slice().sort((p, q) => p.end - q.end);
    if (!ends.length) return '';
    const near = y => (y.e.lat != null ? standsNear(y.e.lat, y.e.lon, 1)[0].p.name : y.e.stand);
    return `<p class="peak">🔥 <b>Schlusszeiten:</b> ${ends.map(y => `${hhmm(y.end)} ${esc(near(y))}`).join(' · ')}</p>`;
  };

  // Antippen klappt die nächsten Taxistände auf
  const row = y => {
    const key = y.e.beginn + '|' + y.e.titel + '|' + y.e.ort;
    const open = week.open === key && y.e.lat != null;
    const first = y.e.lat != null ? standsNear(y.e.lat, y.e.lon, 1)[0] : null;
    return `<li class="ev ${open ? 'open' : ''}">
      <button type="button" class="evbtn" data-act="evOpen" data-k="${esc(key)}" aria-expanded="${open}">
        <span class="badge g${y.e.groesse || 'XL'}">${GROESSE[y.e.groesse || 'XL']}</span>
        <span class="grow"><span class="evt"><b>${hhmm(y.start)}</b> ${esc(y.e.titel)}</span>
          <span class="sub">${esc(y.e.ort)}${y.e.art ? ' · ' + esc(y.e.art) : ''} · Ende ca. ${hhmm(y.end)}</span>
          <span class="sub">🚕 ${first ? `${esc(first.p.name)} ${fmtDist(first.d)}` : esc(y.e.stand)} ${y.e.lat != null ? `<span class="more">${open ? '▲ zu' : '▼ alle Stände'}</span>` : ''}</span></span>
      </button>
      ${open ? nearHtml(y.e.lat, y.e.lon, hhmm(y.end - 20 * 60000)) : ''}</li>`;
  };

  const dayCard = (x, i) => {
    const notes = [];
    if (x.holiday) notes.push(`🎉 ${x.holiday}`);
    if (x.season) notes.push(`🎄 ${x.season.title}`);
    const messeRows = x.messen.map(m => {
      const key = 'messe|' + m.titel + '|' + x.a;
      const open = week.open === key && m.lat != null;
      return `<li class="ev ${open ? 'open' : ''}">
        <button type="button" class="evbtn" data-act="evOpen" data-k="${esc(key)}" aria-expanded="${open}">
          <span class="badge gXL">Messe</span>
          <span class="grow"><span class="evt"><b>${esc(m.titel)}</b> (bis ${dm(parseLocal(m.bis))})</span>
            <span class="sub">Anreise 7–10 Uhr · Schluss 16–19 Uhr</span>
            <span class="sub">🚕 Messe Nord / Messe Süd ${m.lat != null ? `<span class="more">${open ? '▲ zu' : '▼ alle Stände'}</span>` : ''}</span></span>
        </button>
        ${open ? nearHtml(m.lat, m.lon, '') : ''}</li>`;
    }).join('');
    if ([4, 5].includes(dow(x.a))) notes.push('🌙 Ausgeh-Nacht: Ringe, Zülpicher Str., Altstadt');   // Freitag, Samstag
    if (x.wx && x.wx.rain >= 3) notes.push('🌧️ Viel Regen angesagt – mehr Fahrgäste, besonders abends');
    const hidden = x.list.length - x.shown.length;
    return `<section class="card">${head(x, i)}
      ${notes.map(n => `<p class="small">${n}</p>`).join('')}
      ${dayPlanHtml(x.a, x.messen)}
      ${peaks(x)}
      ${messeRows || x.shown.length ? `<ul class="list">${messeRows}${x.shown.map(row).join('')}</ul>` : '<p class="muted">Keine großen Veranstaltungen.</p>'}
      ${hidden > 0 ? `<p class="muted small">+ ${hidden} kleinere Veranstaltung${hidden === 1 ? '' : 'en'} (oben „auch kleinere“ antippen)</p>` : ''}
      ${x.past ? `<p class="muted small">✓ ${x.past} ${x.past === 1 ? 'Veranstaltung ist' : 'Veranstaltungen sind'} heute schon vorbei und ausgeblendet.</p>` : ''}
    </section>`;
  };

  const stand = d && d.stand ? `Stand der Termine: ${dm(new Date(d.stand).getTime())} ${hhmm(new Date(d.stand).getTime())} Uhr` : 'Termine werden geladen …';
  return `<div class="seg">
      ${[3, 7].map(n => `<label class="chip"><input type="radio" name="weekDays" value="${n}" ${week.days === n ? 'checked' : ''}><span>${n} Tage</span></label>`).join('')}
      <label class="chip"><input type="checkbox" name="weekShowM" ${week.showM ? 'checked' : ''}><span>auch kleinere</span></label>
    </div>
    ${days.map(dayCard).join('')}
    <p class="muted small">Tippe auf eine Veranstaltung, um die Taxistände in der Nähe zu sehen (Luftlinie).</p>
    <p class="muted small">${stand}. Quellen: LANXESS arena, Koelnmesse, OpenLigaDB (Fußball), koeln.de (große Veranstaltungsorte), Wetter: Open-Meteo. Endzeiten und Größe sind geschätzt.</p>`;
}

/* ---------- Rendern und Ereignisse ---------- */

const VIEWS = {
  heute: { title: 'Heute', render: viewToday },
  radar: { title: 'Radar', render: viewRadar },
  woche: { title: 'Woche', render: viewWeek },
  coach: { title: 'Coach', render: viewCoach },
  plaetze: { title: 'Karte', render: viewPlaces },
  rechner: { title: 'Rechner', render: viewCalc },
  mehr: { title: 'Mehr', render: viewMore }
};

/* ---------- Breite Bildschirme (iPad): zwei Spalten ---------- */

// Ab 700 px Breite stehen die Karten in zwei Spalten: Jede Karte kommt in die gerade kürzere Spalte.
// So bleibt die Reihenfolge fast gleich, und beim Aufklappen springt nichts von links nach rechts.
// Ab 1000 px (iPad quer) steht auf der Karten-Seite links die Karte und rechts die Liste.
const WIDE_2 = 700, WIDE_SIDE = 1000;
const wideMode = () => window.innerWidth >= WIDE_SIDE ? 2 : window.innerWidth >= WIDE_2 ? 1 : 0;
let viewKids = [], viewMode = -1;

function layoutView() {
  const view = $('#view');
  if (!view) return;
  // Erst alles zurück in eine Spalte (nötig, wenn das Gerät gedreht wurde)
  const old = [...view.children].filter(el => el.classList.contains('cols'));
  if (old.length) {
    viewKids.filter(el => el.isConnected).forEach(el => view.appendChild(el));
    old.forEach(el => el.remove());
  }
  viewKids = [...view.children];
  viewMode = wideMode();
  if (!viewMode) return;
  const group = cls => {
    const box = document.createElement('div'), a = document.createElement('div'), b = document.createElement('div');
    box.className = 'cols' + (cls ? ' ' + cls : ''); a.className = b.className = 'col';
    box.append(a, b);
    return { box, a, b };
  };
  const map = viewKids.find(el => el.classList.contains('mapwrap'));
  if (map) {
    if (viewMode < 2) return;   // hochkant bleibt die Karte über die ganze Breite
    const g = group('side');
    view.insertBefore(g.box, map);
    const rest = viewKids.slice(viewKids.indexOf(map) + 1);
    g.a.appendChild(map);
    rest.forEach(el => g.b.appendChild(el));
    return;
  }
  const groups = [];
  let g = null;
  for (const el of viewKids) {
    if (el.matches('.seg, .banner, p')) { g = null; continue; }   // bleibt über die ganze Breite
    if (!g) { g = group(''); groups.push(g); view.insertBefore(g.box, el); }
    (g.a.offsetHeight <= g.b.offsetHeight ? g.a : g.b).appendChild(el);
  }
  for (const x of groups) if (!x.b.children.length) x.box.classList.add('one');
}

// Gerät gedreht oder Fenster anders groß: neu aufteilen, wenn sich die Spaltenzahl ändert
let wideTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(wideTimer);
  wideTimer = setTimeout(() => {
    if (wideMode() !== viewMode) layoutView();
    if (mapState.map) mapState.map.invalidateSize();
  }, 150);
});

function render() {
  const v = VIEWS[tab];
  destroyMap();   // die Karte wird bei jedem Neuaufbau frisch angelegt
  $('#title').textContent = v.title;
  $('#view').innerHTML = v.render();
  layoutView();
  voiceTop();
  document.body.classList.toggle('mapmode', tab === 'plaetze' && placesMode === 'karte');
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  tickClock();
  if (tab === 'plaetze' && placesMode === 'karte') initMap();
}

function tickClock() {
  const now = Date.now();
  $('#clock').textContent = DAYS[dow(now)] + ' ' + hhmm(now);
}

const ACTIONS = {
  shiftStart() {
    if (activeShift()) return;
    S.shifts.push({ id: uid(), start: Date.now(), end: null });
    save(); render(); toast('Schicht gestartet – gute Fahrt!');
  },
  shiftEnd() {
    const sh = activeShift();
    if (!sh) return;
    if (S.trip) return toast('Bitte zuerst die laufende Fahrt beenden');
    if (!confirm('Schicht jetzt beenden?')) return;
    closeStand();
    sh.end = Date.now();
    save(); render(); toast('Schicht beendet');
  },
  rideNew() { openSheet(rideForm()); },
  standPick() {
    if (!activeShift()) return;
    openSheet(standSheet());
    if (!HP.some(p => p.pos) || posFresh()) return;
    // Standort holen und die nächsten Plätze oben einblenden – solange noch nichts getippt wurde
    const done = msg => { const el = $('#standGeo'); if (el) el.textContent = msg; };
    locate().then(() => {
      done('');
      const s = $('#standSearch');
      if (s && !s.value) $('#standList').innerHTML = standListHtml('');
    }).catch(err => done(err.message));
  },
  hpNear() {
    if (hpNear) { hpNear = false; return render(); }
    toast('Standort wird gesucht …');
    locate().then(() => { hpNear = true; if (tab === 'plaetze') render(); })
      .catch(err => toast(err.message));
  },
  aiCopy() { copyForClaude(); },
  geoCoach() {
    toast('Standort wird gesucht …');
    locate().then(() => { if (tab === 'coach' && !sheetOpen()) render(); }).catch(err => toast(err.message));
  },
  standSet(el) {
    closeStand();
    S.stand = { name: el.dataset.name, since: Date.now() };
    save(); closeSheet(); render(); toast('Du stehst an: ' + el.dataset.name);
  },
  standLeave() { closeStand(); save(); render(); },
  mapStand(el) {
    if (!activeShift()) return toast('Bitte zuerst die Schicht starten');
    closeStand();
    S.stand = { name: el.dataset.name, since: Date.now() };
    save(); tab = 'heute'; render(); window.scrollTo(0, 0);
    toast('Du stehst an: ' + el.dataset.name);
  },
  mapGo(el) {
    const m = mapState.mk && mapState.mk[el.dataset.name];
    if (!m || !mapState.map) return;
    const box = $('#map');
    if (box) window.scrollTo({ top: Math.max(0, box.getBoundingClientRect().top + window.scrollY - 80), behavior: 'smooth' });
    mapState.map.setView(m.getLatLng(), 15, { animate: false });
    m.openPopup();
  },
  mapMe() {
    toast('Standort wird gesucht …');
    locate().then(p => {
      if (mapState.map) { mapState.map.setView([p.lat, p.lon], 15); mapState.followed = true; }
    }).catch(err => toast(err.message));
  },
  tripStart() {
    if (!S.stand) return;
    const now = Date.now();
    S.trip = { place: S.stand.name, wait: Math.max(0, Math.round((now - S.stand.since) / 60000)), start: now };
    S.stand = null;
    save(); render(); toast('Gute Fahrt!');
  },
  tripEnd() { if (S.trip) openSheet(rideForm(S.trip)); },
  tripCancel() {
    if (!confirm('Laufende Fahrt verwerfen? Sie wird nicht gespeichert.')) return;
    S.trip = null;
    save(); render();
  },
  hpFav(el) {
    const name = el.dataset.name;
    const i = S.settings.places.indexOf(name);
    if (i >= 0) S.settings.places.splice(i, 1); else S.settings.places.push(name);
    save(); updateHp();
    toast(i >= 0 ? name + ' entfernt' : name + ' ist jetzt in „Meine Orte“');
  },
  rideDel(el) {
    if (!confirm('Diese Fahrt löschen?')) return;
    S.rides = S.rides.filter(r => r.id !== el.dataset.id);
    save(); render();
  },
  settings() { openSheet(settingsForm()); },
  routePick(el) { pickRouteAlt(Number(el.dataset.i)); },
  routeAgain() { refreshRoute(); },
  routeMap() {
    if (!route.tt) return;
    route.onMap = true;
    tab = 'plaetze'; placesMode = 'karte'; render(); window.scrollTo(0, 0);
  },
  routeMapOff() { route.onMap = false; drawRoute(false); const c = $('#rtChip'); if (c) c.remove(); },
  hereAgain() { locateHere(true); },
  goRadar() { tab = 'radar'; render(); window.scrollTo(0, 0); refreshRadar(false); },
  stauToggle() {
    stauOn = !stauOn;
    try { localStorage.setItem('taxicoach.stau', stauOn ? '1' : '0'); } catch (e) { /* dann gilt es nur bis zum Schließen */ }
    updateStau();
    if (stauOn) { toast('Stauradar an – Verkehr wird geladen …'); loadStau(false).then(updateStau); }
  },
  stauRefresh() {
    toast('Verkehr wird aktualisiert …');
    loadStau(true).then(() => {
      if (tab === 'plaetze' && placesMode === 'karte') updateStau(); else if (tab === 'radar' && !sheetOpen()) render();
      if (mapState.ttFlow && mapState.map && mapState.map.hasLayer(mapState.ttFlow)) mapState.ttFlow.redraw();   // Verkehrsfarben neu holen
      toast(stau.error ? 'Verkehrsdaten nicht erreichbar' : 'Verkehr aktualisiert');
    });
  },
  stauMap() {
    stauOn = true;
    try { localStorage.setItem('taxicoach.stau', '1'); } catch (e) { /* egal */ }
    tab = 'plaetze'; placesMode = 'karte'; render(); window.scrollTo(0, 0);
  },
  stauGo(el) {
    const line = mapState.stauLines && mapState.stauLines[el.dataset.i];
    if (!line || !mapState.map) return;
    const box = $('#map');
    if (box) window.scrollTo({ top: Math.max(0, box.getBoundingClientRect().top + window.scrollY - 80), behavior: 'smooth' });
    mapState.map.fitBounds(line.getBounds(), { padding: [40, 40], maxZoom: 15, animate: false });
    line.openPopup();
  },
  voiceToggle() {
    S.settings.voice = !S.settings.voice;
    save();
    voiceReady = false;
    if (S.settings.voice) {
      const ok = speak('Sprachansage ist an. ' + jetztSpeech(Date.now()), true);
      toast(ok ? 'Sprachansage an – Handy laut stellen und App offen lassen' : 'Dieses Gerät kann nicht vorlesen');
    } else { if (canSpeak()) speechSynthesis.cancel(); toast('Sprachansage aus'); }
    keepAwake();
    voiceTop();
    if (!sheetOpen()) render();
  },
  uberGo(el) { uberPending = { route: el.dataset.route, t: Date.now() }; },
  uberAsk(el) { uberSheet(el.dataset.route); },
  uberDel(el) {
    S.uber = S.uber.filter(x => x.id !== el.dataset.id);
    save(); updateUber();
  },
  radarRefresh() {
    radar.bahnAt = 0; radar.rainAt = 0; radar.loadedAt = 0;
    toast('Wird aktualisiert …');
    refreshRadar(true);
  },
  evOpen(el) {
    const y = window.scrollY;
    week.open = week.open === el.dataset.k ? '' : el.dataset.k;
    render();
    window.scrollTo(0, y);   // nicht nach oben springen
  },
  aiAsk() { askAi(); },
  aiKeyDel() {
    if (!confirm('KI-Schlüssel von diesem Gerät löschen?')) return;
    setAiKey('');
    ai = { loading: false, text: '', error: '', t: 0, cost: null };
    closeSheet(); render(); toast('KI-Schlüssel gelöscht');
  },
  sheetClose() { closeSheet(); },
  exportCsv() {
    if (!S.rides.length) return toast('Noch keine Fahrten vorhanden');
    exportCsv();
  },
  exportJson() { backupNow(); },
  backupNow() { backupNow(); },
  importJson() { $('#importFile').click(); },
  wipe() {
    if (!confirm('Wirklich ALLE Fahrten, Schichten, Einstellungen und den KI-Schlüssel löschen? Das kann nicht rückgängig gemacht werden.')) return;
    S = JSON.parse(JSON.stringify(DEFAULTS));
    setAiKey('');
    ai = { loading: false, text: '', error: '', t: 0, cost: null };
    save(); tab = 'heute'; render(); toast('Alles gelöscht');
  }
};

const FORMS = {
  route(f) { calcRoute(f); },
  uber(f) {
    const price = num(f.price.value);
    if (price <= 0) { f.price.focus(); return toast('Bitte den Uber-Preis eintragen'); }
    const e = { id: uid(), t: Date.now(), route: uberSel, price };
    S.uber.push(e);
    save();
    if (sheetOpen()) closeSheet();
    if (tab === 'radar') render(); else updateUber();
    const j = uberJudge(e);
    toast(j.lvl === 'hoch' ? 'Uber hat die Preise erhöht – viel Nachfrage!' : j.lvl === 'normal' ? 'Uber nimmt normale Preise' : 'Uber-Preis gespeichert');
  },
  ride(f) {
    const sh = activeShift();
    if (!sh) { closeSheet(); return toast('Bitte zuerst eine Schicht starten'); }
    const amount = num(f.amount.value);
    if (amount <= 0) { f.amount.focus(); return toast('Bitte den Fahrpreis eintragen'); }
    const trip = f.dataset.trip === '1' ? S.trip : null;
    let place;
    if (trip) {
      place = trip.place;
    } else {
      const custom = f.placeNew.value.trim();
      place = custom || (f.place && f.place.value) || '';
      if (custom && !S.settings.places.some(p => p.toLowerCase() === custom.toLowerCase())) S.settings.places.push(custom);
    }
    const pay = f.pay.value || 'Bar';
    const src = f.src.value || 'Halteplatz';
    const now = Date.now();
    const ride = { id: uid(), shiftId: sh.id, t: now, amount, tip: Math.max(0, num(f.tip.value)), pay, place, src };
    if (trip) {   // Fahrt ab Halteplatz: Warte- und Fahrzeit merken, daraus entsteht die Rangliste
      ride.wait = trip.wait;
      ride.dur = Math.max(0, Math.round((now - trip.start) / 60000));
      S.trip = null;
    }
    S.rides.push(ride);
    S.last = { pay, src };
    save(); closeSheet(); render(); toast('Fahrt gespeichert: ' + eur(amount));
  },
  settings(f) {
    const s = S.settings;
    s.goal = Math.max(0, num(f.goal.value));
    const places = f.places.value.split('\n').map(x => x.trim().slice(0, 40)).filter(Boolean);
    s.places = [...new Set(places)];
    s.aiModel = AI_MODELS[f.aimodel.value] ? f.aimodel.value : 'opus';
    const key = f.aikey.value.trim();
    if (key) setAiKey(key);
    save(); closeSheet(); render();
    toast(key && !key.startsWith('sk-ant-') ? 'Gespeichert – der Schlüssel sieht aber ungewöhnlich aus' : 'Gespeichert');
  }
};

document.addEventListener('click', e => {
  const tabBtn = e.target.closest('#tabs button');
  if (tabBtn) {
    tab = tabBtn.dataset.tab; render(); window.scrollTo(0, 0);
    if (tab === 'rechner') locateHere(false);
    if (tab === 'radar' || tab === 'heute') refreshRadar(false);
    if (tab === 'woche') Promise.all([loadRadar(false), loadWeekWeather()]).then(() => { if (tab === 'woche' && !sheetOpen()) render(); });
    return;
  }
  const act = e.target.closest('[data-act]');
  if (act && ACTIONS[act.dataset.act]) { ACTIONS[act.dataset.act](act); return; }
  if (e.target.id === 'sheet') closeSheet(); // Tipp neben das Formular schließt es
});

document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  FORMS[f.dataset.form](f);
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset && t.dataset.check != null) {
    S.check.done[t.dataset.check] = t.checked;
    save(); render(); return;
  }
  if (t.name === 'hpChan') { hpChan = Number(t.value); updateHp(); return; }
  if (t.name === 'uberRoute') { uberSel = t.value; updateUber(); return; }
  if (t.name === 'placesMode') { placesMode = t.value; render(); window.scrollTo(0, 0); return; }
  if (t.name === 'weekDays') { week.days = Number(t.value); render(); return; }
  if (t.name === 'weekShowM') { week.showM = t.checked; render(); return; }
  if (t.id === 'importFile' && t.files[0]) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const d = JSON.parse(reader.result);
        if (!d || !Array.isArray(d.rides) || !Array.isArray(d.shifts)) throw new Error('format');
        if (!confirm('Sicherung laden? Die jetzigen Daten auf diesem Gerät werden ersetzt.')) return;
        S = merge(d); save(); render(); toast('Sicherung geladen');
      } catch (err) { toast('Diese Datei ist keine gültige Sicherung'); }
    };
    reader.readAsText(t.files[0]);
    t.value = '';
  }
});

document.addEventListener('input', e => {
  if (['calcKm', 'calcWait', 'calcLarge'].includes(e.target.id)) updateCalc();
  if (e.target.id === 'hpSearch') { hpQuery = e.target.value; updateHp(); }
  if (e.target.id === 'standSearch') $('#standList').innerHTML = standListHtml(e.target.value);
});

document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheetOpen()) closeSheet(); });

// Laufende Zahlen aktuell halten, ohne ein offenes Formular oder eine Eingabe zu stören
setInterval(() => {
  tickClock();
  if (sheetOpen()) return;
  if (['heute', 'coach', 'radar'].includes(tab)) render();
}, 30000);
setInterval(() => { if (!document.hidden) refreshRadar(false); }, 5 * 60000);
setInterval(watchTick, 30000);
setTimeout(watchTick, 4000);
// iPhone: Vorlesen geht erst nach einem Tipp – beim ersten Tipp stumm „anwerfen“
let voicePrimed = false;
document.addEventListener('click', () => {
  if (voicePrimed || !S.settings.voice || !canSpeak()) return;
  voicePrimed = true;
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* dann bleibt es still */ }
}, true);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  refreshRadar(false);
  watchTick();
  // Zurück von Uber: gleich nach dem Preis fragen
  if (uberPending) {
    const p = uberPending, age = Date.now() - p.t;
    uberPending = null;
    if (age > 1500 && age < 10 * 60000 && !sheetOpen()) uberSheet(p.route);
  }
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

render();
refreshRadar(true);
