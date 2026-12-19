/* Printable fighter cards for one gang.
 *
 *   node scripts/make-cards.mjs mycelium [out.html]
 *
 * The site is a screen that needs a connection and a dark room. This is
 * the other half: paper that goes on the table next to the models, one
 * card per fighter, cut lines down the middle of an A4 sheet.
 *
 * Everything on a card is derived the same way the site derives it -
 * experience is the sheet's number plus every point the battle log and
 * the downtime records have paid since, and a statline is what the
 * fighter fights at now rather than what the roster was written with.
 * The derivations are short and they are copied here on purpose: a
 * build step cannot import assets/app.js, which is a browser IIFE. If
 * one of them changes there, change it here. The check at the bottom of
 * this file prints both numbers so a drift is visible.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));

/* ---------- the derivations, as assets/app.js has them ---------- */

const LEVEL_FLOOR = [1, 4, 7, 10, 13, 19, 25, 31, 37, 49, 61, 73,
                     85, 97, 109, 121, 133, 157, 181, 205, 229];

function levelOf(total) {
  if (total == null || total < LEVEL_FLOOR[0]) return null;
  let i = LEVEL_FLOOR.length - 1;
  while (i > 0 && total < LEVEL_FLOOR[i]) i -= 1;
  const level = i + 1;
  const title = level >= 21 ? 'Legend of the Underhive'
              : level >= 17 ? 'Gang legend'
              : level >= 13 ? 'Gang hero'
              : level >= 9  ? 'Gang exemplar'
              : level >= 5  ? 'Gang member'
              :               'Rookie';
  return { level, title, next: level < LEVEL_FLOOR.length ? LEVEL_FLOOR[level] : null };
}

const RENOWN = { xp: 1, takedown: 3, scar: 2, honour: 5 };

const STAT_HEAD = ['M', 'WS', 'BS', 'S', 'T', 'W', 'I', 'A', 'Sv', 'Ld', 'Cl', 'Wil', 'Int'];
const STAT_SLOT = {
  movement: 0, 'weapon skill': 1, 'ballistic skill': 2, strength: 3,
  toughness: 4, wounds: 5, initiative: 6, attacks: 7, save: 8,
  leadership: 9, cool: 10, willpower: 11, intelligence: 12
};
/* A stat written with a plus is rolled against, and a 3+ fighter is better
   than a 4+ one, so an advance walks it down and a penalty walks it up.
   Everything else is counted up and moves the obvious way. */
const isTargetStat = (value) => String(value).indexOf('+') !== -1;

function logXpOf(data, gangId, name) {
  const out = [];
  for (const b of data.battles || []) {
    for (const r of b.rewards || []) {
      if (r.gang !== gangId) continue;
      for (const f of r.fighters || []) {
        if (f.fighter !== name) continue;
        out.push({ battle: b, xp: f.xp || 0, takedowns: f.takedowns || 0,
                   objective: !!f.objective, injury: f.injury });
      }
    }
  }
  return out;
}

function downtimeOf(data, gangId, name) {
  return (data.endOfCycle || [])
    .filter((e) => e.gang === gangId && e.fighter === name)
    .sort((a, b) => (a.cycle || 0) - (b.cycle || 0));
}

function injuryMods(games) {
  const out = {};
  for (const g of games) {
    if (!g.injury) continue;
    const m = /\(\s*([+-]\d+)\s+([A-Za-z ]+?)\s*\)/.exec(g.injury);
    if (!m) continue;
    const slot = STAT_SLOT[m[2].toLowerCase()];
    if (slot == null) continue;
    (out[slot] ??= []).push({ by: parseInt(m[1], 10), why: g.injury });
  }
  return out;
}

function shiftStat(value, by, isTarget) {
  const s = String(value);
  const m = /-?\d+/.exec(s);
  if (!m) return null;
  let n = parseInt(m[0], 10) + (isTarget ? -by : by);
  if (n < (isTarget ? 2 : 0)) n = isTarget ? 2 : 0;
  return s.slice(0, m.index) + n + s.slice(m.index + m[0].length);
}

/* ---------- what one card knows about itself ---------- */

function sheetOf(data, gangId, f) {
  const games = logXpOf(data, gangId, f.name);
  const acts = downtimeOf(data, gangId, f.name);
  const earned = games.reduce((n, g) => n + g.xp, 0);
  const trained = acts.reduce((n, e) => n + (e.xp || 0), 0);
  const total = (f.xp || 0) + earned + trained;
  /* Both places a lasting injury can come from: off a floor, which is
     the battle log, and off a doctor's table, which is a downtime
     action. assets/app.js reads the two as one list and so does this. */
  const mods = injuryMods([...games, ...acts]);

  const kills = games.reduce((n, g) => n + g.takedowns, 0);
  const parked = games.filter((g) => g.objective).length;
  /* What the card prints is every mark the fighter still carries,
     wherever it came from, because somebody holding the paper wants to
     know why the line reads what it reads. What renown PAYS for is
     narrower: two a piece for a lasting injury carried out of a game,
     and a doctor's table is not a game. The two counts are kept apart
     on purpose. */
  const scars = [...games, ...acts].filter((g) => g.injury).map((g) => g.injury);
  const foughtFor = games.filter((g) => g.injury).length;
  const honours = (data.honours || [])
    .filter((o) => o.gang === gangId && o.fighter === f.name);
  const renown = (earned - parked) * RENOWN.xp + kills * RENOWN.takedown +
                 foughtFor * RENOWN.scar + honours.length * RENOWN.honour;

  /* The statline as fought, slot by slot, each one saying whether an
     injury moved it. */
  const line = (f.stats || []).map((v, n) => {
    const list = mods[n] || [];
    const by = list.reduce((t, x) => t + x.by, 0);
    const shown = by ? shiftStat(v, by, isTargetStat(v)) : null;
    /* The sign on the record is how much good it did them, so a minus is a
       worse fighter whichever way the number moved. Impressive Scars is the
       one result that walks a stat the right way, and it should not print
       in the colour the rest of the table gets. */
    const moved = by && shown !== String(v) ? (by < 0 ? 'is-worse' : 'is-better') : null;
    return { value: shown == null ? String(v) : shown, moved };
  });

  const wounds = parseInt(/-?\d+/.exec(line[5]?.value ?? '1')?.[0] ?? '1', 10) || 1;

  return { f, total, level: levelOf(f.xp != null || earned || trained ? total : null),
           renown, scars, honours, line, wounds, games: games.length,
           kills, earned, trained };
}

/* ---------- paper ---------- */

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* A game pays experience in four kinds, so the boxes are grouped by
   kind rather than run together as one tally: what is ticked says
   where the points came from, and each group is deep enough to hold a
   good game. The climb to the next level is a number on the line
   above, because a box here now means an event and not a rung. */
const XP_GROUPS = [['Objective', 1], ['Assist', 3], ['SI', 4], ['OoA', 5]];

const boxes = (n) => Array.from({ length: n }, () => '<i class="box"></i>').join('');

const xpBoxes = () => XP_GROUPS
  .map(([label, n]) => `<span class="t-grp"><em>${label}</em>${boxes(n)}</span>`)
  .join('');

function cardHtml(s, gang) {
  const f = s.f;
  const bits = [];

  bits.push('<header class="c-head">');
  bits.push(`<h2>${esc(f.name)}</h2>`);
  if (f.rating) bits.push(`<span class="c-rating">${f.rating}</span>`);
  bits.push('</header>');
  bits.push(`<p class="c-role">${esc([f.archetype, (f.keywords || []).join(', ')]
    .filter(Boolean).join(' • '))}</p>`);

  const chips = [];
  if (s.level) chips.push(`<span class="chip"><b>L${s.level.level}</b> ${esc(s.level.title)}</span>`);
  chips.push(`<span class="chip"><b>${s.total}</b> XP</span>`);
  if (s.renown > 0) chips.push(`<span class="chip"><b>${s.renown}</b> renown</span>`);
  if (s.kills) chips.push(`<span class="chip"><b>${s.kills}</b> taken out</span>`);
  bits.push(`<p class="c-chips">${chips.join('')}</p>`);

  if (s.line.length) {
    bits.push('<table class="stats"><thead><tr>' +
      STAT_HEAD.map((k, n) => `<th${n === 9 ? ' class="split"' : ''}>${k}</th>`).join('') +
      '</tr></thead><tbody><tr>' +
      s.line.map((c, n) => `<td class="${n === 9 ? 'split ' : ''}${c.moved || ''}">` +
        `${esc(c.value)}</td>`).join('') +
      '</tr></tbody></table>');
  }

  if ((f.weapons || []).length) {
    bits.push('<table class="weps"><thead><tr><th>Weapon</th><th>SR</th><th>LR</th>' +
      '<th>Str</th><th>AP</th><th>L</th><th>Traits</th></tr></thead><tbody>' +
      f.weapons.map((w) => '<tr>' +
        `<td class="w-name">${esc(w.name)}</td>` +
        ['sr', 'lr', 'str', 'ap', 'l']
          .map((k) => `<td class="w-num">${esc(w[k] === '' || w[k] == null ? '–' : w[k])}</td>`)
          .join('') +
        `<td class="w-tr">${esc((w.traits || []).join(', ') || '–')}</td></tr>`).join('') +
      '</tbody></table>');
  }

  for (const [label, list] of [['Skills', f.skills], ['Rules', f.rules], ['Gear', f.wargear]]) {
    if (!(list || []).length) continue;
    bits.push(`<p class="c-list"><span>${label}</span>${esc(list.join(', '))}</p>`);
  }
  if (s.scars.length) {
    bits.push(`<p class="c-list is-hurt"><span>Scars</span>${esc(s.scars.join('; '))}</p>`);
  }
  if (s.honours.length) {
    bits.push(`<p class="c-list"><span>Honours</span>` +
      esc(s.honours.map((o) => o.title || o.name).join(', ')) + '</p>');
  }
  if (f.status) bits.push(`<p class="c-note">${esc(f.status)}</p>`);

  /* The part the pencil uses: what the fighter has now, how far the
     next level is, and a box for every point a game can pay, grouped
     by what pays it. A fighter at the top of the ladder has nothing to
     climb to and gets the number alone. */
  const climb = s.level && s.level.next ? s.level.next - s.total : 0;
  bits.push(`<div class="scribble"></div>`);
  bits.push(`<div class="track"><span class="t-row"><em>XP now</em>` +
    `<b class="t-num">${s.total}</b>` +
    (climb > 0 ? `<span class="lvl">${climb} to L${s.level.level + 1}</span>` : '') +
    `</span>` +
    `<span class="t-row t-xp">` + xpBoxes() + `</span>` +
    `</div>`);

  bits.push(`<footer class="c-foot"><span>${esc(gang.short || gang.name)}</span>` +
    `<span>${esc(gang.house || '')}</span></footer>`);

  return `<article class="card">${bits.join('')}</article>`;
}

function gangCardHtml(sheets, gang, data) {
  const rating = sheets.reduce((n, s) => n + (s.f.rating || 0), 0);
  const rows = sheets.map((s) =>
    `<tr><td>${esc(s.f.name)}</td><td class="n">${s.f.rating || '–'}</td>` +
    `<td class="n">${s.total}</td><td class="n">${s.level ? 'L' + s.level.level : '–'}</td>` +
    `<td class="n">${s.renown || '–'}</td></tr>`).join('');
  return '<article class="card is-gang">' +
    `<header class="c-head"><h2>${esc(gang.name)}</h2>` +
    `<span class="c-rating">${rating}</span></header>` +
    `<p class="c-role">${esc([gang.house, gang.player ? 'played by ' + gang.player : '']
      .filter(Boolean).join(' • '))}</p>` +
    `<p class="c-chips"><span class="chip"><b>${sheets.length}</b> fighters</span>` +
    `<span class="chip"><b>${rating}</b> rating</span>` +
    `<span class="chip">Cycle <b>${data.campaign?.cycle ?? '–'}</b></span></p>` +
    '<table class="weps roll"><thead><tr><th>Fighter</th><th>Rt</th><th>XP</th>' +
    '<th>Lv</th><th>Ren</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<p class="c-note">Printed from the campaign record. Experience and ' +
    'statlines are current to the last battle written into the log; pencil ' +
    'anything newer in the boxes.</p>' +
    `<footer class="c-foot"><span>The Hollow Reach</span>` +
    `<span>as of ${esc(data.campaign?.lastUpdated || '')}</span></footer></article>`;
}

const CSS = `
:root { --accent: GANGCOLOR; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: #6b6b6b; color: #15120f;
  font: 7.8pt/1.34 ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.sheet {
  width: 210mm; min-height: 297mm; margin: 6mm auto; padding: 8mm;
  background: #fff; display: grid;
  grid-template-columns: 1fr 1fr; grid-auto-rows: 91mm;
  gap: 4mm; align-content: start;
  box-shadow: 0 2mm 6mm rgba(0,0,0,0.4);
}
.card {
  border: 0.35mm dashed #8d8d8d; border-radius: 1.5mm;
  padding: 3mm 3.2mm; overflow: hidden;
  display: flex; flex-direction: column;
}
.c-head {
  display: flex; align-items: baseline; gap: 2mm;
  border-bottom: 0.6mm solid var(--accent); padding-bottom: 0.8mm;
}
.c-head h2 { margin: 0; font-size: 11pt; line-height: 1.1; letter-spacing: 0.01em; flex: 1; }
.c-rating {
  font: 700 9pt/1 ui-monospace, "Cascadia Mono", Consolas, monospace;
  padding: 0.6mm 1.4mm; border: 0.3mm solid #15120f; border-radius: 1mm;
}
.c-role { margin: 1.2mm 0 0; font-size: 6.9pt; color: #4b443d; text-transform: uppercase; letter-spacing: 0.03em; }
.c-chips { margin: 1.4mm 0 0; display: flex; flex-wrap: wrap; gap: 1mm; }
.chip {
  font-size: 6.5pt; padding: 0.5mm 1.2mm; border: 0.25mm solid #b8b0a6;
  border-radius: 1mm; background: #f4f1ec; white-space: nowrap;
}
.chip b { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; }
table { width: 100%; border-collapse: collapse; margin-top: 1.8mm; }
.stats th, .stats td {
  border: 0.25mm solid #a9a19a; text-align: center; padding: 0.5mm 0;
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 6.6pt;
}
.stats th { background: #ece7e0; font-size: 6.1pt; letter-spacing: 0.02em; }
.stats td { font-size: 8.2pt; font-weight: 700; }
.stats .split { border-left-width: 0.6mm; }
.stats td.is-worse { background: #f2dede; }
.stats td.is-better { background: #dcecd6; }
.stats td.is-worse::after, .stats td.is-better::after {
  content: "*"; font-size: 5.5pt; vertical-align: super;
}
.weps th, .weps td {
  border-bottom: 0.2mm solid #d4cec7; padding: 0.6mm 0.8mm;
  text-align: left; vertical-align: top;
}
.weps th { font-size: 6pt; text-transform: uppercase; letter-spacing: 0.04em; color: #6b625a; border-bottom-color: #a9a19a; }
.weps td { font-size: 6.8pt; }
.w-name { font-weight: 600; }
.w-num { text-align: center; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; width: 6.5%; }
.w-tr { color: #4b443d; font-size: 6.2pt; }
.c-list { margin: 1.3mm 0 0; font-size: 6.8pt; }
.c-list span {
  display: inline-block; min-width: 11mm; font-size: 6pt; text-transform: uppercase;
  letter-spacing: 0.04em; color: #6b625a;
}
.c-list.is-hurt { color: #8a2f2f; }
.c-list.is-hurt span { color: #8a2f2f; }
.c-note {
  margin: 1.4mm 0 0; font-size: 5.9pt; font-style: italic; color: #5c544c;
  /* The note is the one thing on a card that can run long, so it is the
     one thing allowed to lose its tail. The boxes underneath are what
     the pencil needs and they stay on the card. */
  min-height: 0; overflow: hidden;
}
.track {
  margin-top: auto; padding-top: 1.6mm; border-top: 0.25mm solid #cfc8c1;
  display: flex; flex-wrap: wrap; gap: 1mm 3mm; align-items: center;
}
.t-row { display: inline-flex; align-items: center; gap: 0.8mm; font-size: 5.8pt; }
.t-row em {
  font-style: normal; text-transform: uppercase; letter-spacing: 0.04em;
  color: #6b625a; font-size: 5.9pt;
}
.t-num {
  font: 700 9pt/1 ui-monospace, "Cascadia Mono", Consolas, monospace;
  padding: 0 0.6mm; border-bottom: 0.4mm solid var(--accent);
}
.t-xp { flex: 1 0 100%; justify-content: space-between; flex-wrap: wrap; gap: 0.6mm 2mm; }
.t-grp { display: inline-flex; align-items: center; gap: 0.9mm; }
.t-grp em { text-transform: none; letter-spacing: 0.01em; }
.t-grp .box:last-child { margin-right: 0; }
.lvl {
  font-size: 5.6pt; letter-spacing: 0.04em; color: var(--accent);
  border-left: 0.5mm solid var(--accent); padding: 0 0.7mm 0 0.6mm;
  margin-right: 0.3mm; white-space: nowrap;
}
/* Whatever height the card has left over, ruled, for the things a game
   produces that the record has not been told about yet. */
.scribble {
  flex: 1; min-height: 0; margin-top: 1.6mm;
  background-image: repeating-linear-gradient(
    to bottom, transparent 0, transparent 5.2mm,
    #ddd7d0 5.2mm, #ddd7d0 5.45mm);
}
.box {
  display: inline-block; width: 2.7mm; height: 2.7mm;
  border: 0.25mm solid #8a827a; border-radius: 0.3mm; margin-right: 0.4mm;
}
.c-foot {
  display: flex; justify-content: space-between; gap: 2mm; margin-top: 1.4mm;
  font-size: 5.4pt; text-transform: uppercase; letter-spacing: 0.06em; color: #8a827a;
}
.is-gang .roll td, .is-gang .roll th { font-size: 6.6pt; }
.is-gang .roll .n { text-align: right; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; }
.hint {
  max-width: 210mm; margin: 6mm auto 0; padding: 0 8mm; color: #efe9e1; font-size: 9pt;
}
@media print {
  body { background: #fff; }
  .hint { display: none; }
  .sheet {
    width: auto; min-height: 0; margin: 0; padding: 0; box-shadow: none;
    break-after: page; page-break-after: always;
  }
  .sheet:last-child { break-after: auto; page-break-after: auto; }
  .card { border-color: #9a9a9a; }
}
@page { size: A4 portrait; margin: 8mm; }
`;

/* ---------- build ---------- */

const gangId = process.argv[2];
if (!gangId) {
  console.error('usage: node scripts/make-cards.mjs <gang-id> [out.html]');
  process.exit(1);
}
const data = read('data/campaign.json');
const gang = (data.gangs || []).find((g) => g.id === gangId);
if (!gang) {
  console.error(`no gang "${gangId}". known: ` + (data.gangs || []).map((g) => g.id).join(', '));
  process.exit(1);
}
if (!gang.roster) { console.error(`${gangId} has no roster file`); process.exit(1); }
const roster = read(gang.roster);

const sheets = (roster.fighters || []).map((f) => sheetOf(data, gangId, f));
const cards = sheets.map((s) => cardHtml(s, gang));
cards.push(gangCardHtml(sheets, gang, data));

/* Six to a sheet, and a sheet is a page. */
const PER_PAGE = 6;
const pages = [];
for (let i = 0; i < cards.length; i += PER_PAGE) {
  pages.push('<section class="sheet">' + cards.slice(i, i + PER_PAGE).join('') + '</section>');
}

const out = process.argv[3] || resolve(ROOT, `cards-${gangId}.html`);
writeFileSync(out, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(gang.name)} — fighter cards</title>
<style>${CSS.replace('GANGCOLOR', gang.color || '#15120f')}</style>
</head>
<body>
${pages.join('\n')}
<p class="hint">${cards.length} cards on ${pages.length} ${pages.length === 1 ? 'page' : 'pages'},
A4 portrait. Print at 100% — no shrink-to-fit — and cut on the dashed lines.</p>
</body>
</html>
`);

console.log(`${out}`);
console.log(`${sheets.length} fighters, ${pages.length} pages`);
for (const s of sheets) {
  console.log(`  ${s.f.name}: ${s.total} XP` +
    (s.level ? ` (L${s.level.level} ${s.level.title})` : '') +
    `, ${s.renown} renown, W${s.wounds}` +
    (s.scars.length ? `, carrying ${s.scars.join('; ')}` : ''));
}
