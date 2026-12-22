#!/usr/bin/env node
/* Validates data/campaign.json so a typo can never ship a broken map.
   Usage: node scripts/validate.mjs [path]  (default: data/campaign.json) */

import { readFileSync } from 'node:fs';

const path = process.argv[2] ?? 'data/campaign.json';
const errors = [];
const warnings = [];

let data;
try {
  data = JSON.parse(readFileSync(path, 'utf8'));
} catch (err) {
  console.error(`FAIL  ${path} is not valid JSON: ${err.message}`);
  process.exit(1);
}

const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);

/* --- campaign block --- */
const c = data.campaign;
if (!c || typeof c !== 'object') err('campaign: missing object');
else {
  if (!c.name) err('campaign.name: required');
  if (c.cycle != null && !Number.isInteger(c.cycle)) err('campaign.cycle: must be an integer');
  if (c.lastUpdated && !/^\d{4}-\d{2}-\d{2}$/.test(c.lastUpdated)) {
    err(`campaign.lastUpdated: expected YYYY-MM-DD, got "${c.lastUpdated}"`);
  }
}

/* --- the campaign plan: named phases, each lasting whole cycles --- */
{
  const phases = Array.isArray(c?.phases) ? c.phases : [];
  if (!phases.length) warn('campaign.phases: no plan, so the Campaign tab has nothing to show');

  const phaseIds = new Set();
  let planned = 0;
  for (const [i, p] of phases.entries()) {
    const at = `campaign.phases[${i}]`;
    if (!p.id) err(`${at}.id: required`);
    else if (phaseIds.has(p.id)) err(`${at}.id: duplicate "${p.id}"`);
    else phaseIds.add(p.id);
    if (!p.name) err(`${at}.name: required`);
    if (!Number.isInteger(p.cycles) || p.cycles < 1) {
      err(`${at}.cycles: expected a whole number of cycles, got ${JSON.stringify(p.cycles)}`);
    } else planned += p.cycles;
  }

  if (planned && Number.isInteger(c?.cycle)) {
    if (c.cycle < 1) err(`campaign.cycle: ${c.cycle} is before the campaign starts`);
    else if (c.cycle > planned) {
      err(`campaign.cycle: ${c.cycle} is past the end of the plan (${planned} cycles)`);
    }
  }
  if (c?.phase) {
    warn('campaign.phase: no longer read; the phase comes from campaign.cycle and campaign.phases');
  }
}

/* --- map block --- */
const isPolygon = (p) =>
  Array.isArray(p) && p.length >= 3 &&
  p.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every((n) => typeof n === 'number'));

const map = data.map;
if (!map || typeof map !== 'object') err('map: missing object');
else {
  if (!map.viewBox) err('map.viewBox: required');
  if (!isPolygon(map.boundary)) err('map.boundary: expected an array of at least 3 [x, y] points');
  if (!map.inner || typeof map.inner !== 'object') err('map.inner: missing object');
  else if (!isPolygon(map.inner.polygon)) err('map.inner.polygon: expected an array of [x, y] points');
}

/* --- gangs --- */
const gangs = Array.isArray(data.gangs) ? data.gangs : [];
if (!gangs.length) err('gangs: expected at least one gang');

const gangIds = new Set();
for (const [i, g] of gangs.entries()) {
  const at = `gangs[${i}]`;
  if (!g.id) err(`${at}.id: required`);
  else if (gangIds.has(g.id)) err(`${at}.id: duplicate "${g.id}"`);
  else gangIds.add(g.id);

  if (!g.name) err(`${at}.name: required`);
  if (!g.color) err(`${at}.color: required`);
  else if (!/^#[0-9a-fA-F]{6}$/.test(g.color)) err(`${at}.color: expected #rrggbb, got "${g.color}"`);
  if (!g.short) warn(`${at}.short: no short map label; the map falls back to the house name (${g.name})`);
  if (g.rating != null && typeof g.rating !== 'number') err(`${at}.rating: must be a number`);
  if (g.reputation !== undefined) {
    err(`${at}.reputation: reputation is worked out from the battles and the ` +
        `standings of the ground held, so it is not stored on a gang`);
  }
}

/* The N26 territory types: the core D66 table, plus the house journal holdings.
   Names come from the published Territory Selection Table; a type outside this
   list is almost always a typo or a leftover from the invented placeholders. */
const N26_TYPES = new Set([
  'Settlement',
  'Bullet Den', 'Rogue Doc Shop', 'Mess Shack', 'Drinking Hole', 'Fence Hangout',
  'Bounty Den', 'Generatorium', 'Corpse Farm', 'Tunnels', 'Tech Bazaar',
  'Promethium Cache', 'Collapsed Dome', 'Bone Shrine', 'Mine Workings',
  'Gambling Den', 'Synth Still', 'Old Ruins', 'Fighting Pit',
  /* House of Chains (Goliath) */
  'Slug House', 'Flesh-makers Theatre', 'Fight Arena', 'Amneo-vats', 'Feasting Hall', 'Badzone Smelter',
  /* House of Blades (Escher) */
  'Phelynx Pen', 'Bio-lab', 'Wyld Den', 'Rogue Las Factoria', 'Chem Arena', 'Shivver Den',
  /* House of Iron (Orlock) */
  'Ammo Factoria', 'Vehicle Workshop', 'Wild Snake Distillery', 'Scrap Mine', 'Toll Road', 'Container Stacks'
]);

/* --- territories --- */
const territories = Array.isArray(data.territories) ? data.territories : [];
if (!territories.length) err('territories: expected at least one territory');

const terrIds = new Set();
let outerCount = 0, innerCount = 0, settlements = 0;

for (const [i, t] of territories.entries()) {
  const at = `territories[${i}]`;
  if (!t.id) err(`${at}.id: required`);
  else if (terrIds.has(t.id)) err(`${at}.id: duplicate "${t.id}"`);
  else terrIds.add(t.id);

  if (t.section !== 'outer' && t.section !== 'inner') {
    err(`${at}.section: expected "outer" or "inner", got ${JSON.stringify(t.section)}`);
  }

  if (t.section === 'outer') {
    outerCount++;
    if (!t.name) err(`${at}.name: required for a charted territory`);
    if (!isPolygon(t.polygon)) err(`${at}.polygon: a charted territory needs a shape`);
    for (const k of ['labelX', 'labelY']) {
      if (typeof t[k] !== 'number') err(`${at}.${k}: required number (label position)`);
    }
    if (!N26_TYPES.has(t.type)) err(`${at}.type: "${t.type}" is not an N26 territory type`);
    if (!Number.isInteger(t.income) || t.income < 0) {
      err(`${at}.income: expected whole credits a cycle, got ${JSON.stringify(t.income)}`);
    }
    if (t.settlement) settlements++;
  }

  /* A holding that pays reputation carries the number as well as the line
     of prose, because the number is what the site adds up. */
  if (t.rep !== undefined && t.rep !== null) {
    if (!Number.isInteger(t.rep) || t.rep < 1) {
      err(`${at}.rep: expected whole reputation paid while held, got ${JSON.stringify(t.rep)}`);
    }
    if (!t.standing) {
      err(`${at}.rep: a holding that pays reputation needs a standing line saying so`);
    }
  } else if (t.standing && /reputation/i.test(t.standing)) {
    err(`${at}.standing: says reputation but no rep number, so nothing is added up`);
  }

  if (t.section === 'inner') {
    innerCount++;
    if (!t.designation && !t.name) err(`${at}: a deep holding needs a designation or a name`);
    if (!isPolygon(t.polygon)) err(`${at}.polygon: the deep is charted, so every holding needs a shape`);
    for (const k of ['labelX', 'labelY']) {
      if (typeof t[k] !== 'number') err(`${at}.${k}: required number (label position)`);
    }
    /* surveyed means "we know what it is", not "we know where it is" */
    if (t.surveyed && !t.name) err(`${at}: marked surveyed but has no name`);
    if (!t.surveyed && t.name) {
      warn(`${at}: has the name "${t.name}" but is not marked surveyed, so it still reads as blank`);
    }
  }

  if (t.owner != null && !gangIds.has(t.owner)) {
    err(`${at}.owner: "${t.owner}" is not a known gang id`);
  }
  if (t.contested != null && typeof t.contested !== 'boolean') {
    err(`${at}.contested: must be true or false`);
  }
}

/* --- link integrity (shared borders are mutual) --- */
const linkSet = new Set();
for (const t of territories) {
  for (const other of t.links ?? []) {
    if (!terrIds.has(other)) {
      err(`territories["${t.id}"].links: "${other}" is not a known territory id`);
      continue;
    }
    if (other === t.id) err(`territories["${t.id}"].links: links to itself`);
    linkSet.add(`${t.id}>${other}`);
  }
}
for (const key of linkSet) {
  const [a, b] = key.split('>');
  if (!linkSet.has(`${b}>${a}`)) {
    warn(`border "${a}" -> "${b}" is one-way; add "${a}" to "${b}".links`);
  }
}

/* --- gateways --- */
const gatewayIds = new Set();
for (const [i, gw] of (data.gateways ?? []).entries()) {
  const at = `gateways[${i}]`;
  if (!gw.id) err(`${at}.id: required`);
  else if (gatewayIds.has(gw.id) || terrIds.has(gw.id)) err(`${at}.id: duplicate "${gw.id}"`);
  else gatewayIds.add(gw.id);

  if (!gw.name) err(`${at}.name: required`);
  for (const k of ['x', 'y']) {
    if (typeof gw[k] !== 'number') err(`${at}.${k}: required number (map position)`);
  }
  if (!Array.isArray(gw.from) || !gw.from.length) err(`${at}.from: expected at least one territory id`);
  for (const f of gw.from ?? []) {
    if (!terrIds.has(f)) err(`${at}.from: "${f}" is not a known territory id`);
  }
  if (gw.discoveredBy && !gangIds.has(gw.discoveredBy)) {
    err(`${at}.discoveredBy: "${gw.discoveredBy}" is not a known gang id`);
  }
}

/* --- obligations: what a gang owes every cycle, before it spends --- */
for (const g of data.gangs ?? []) {
  const seen = new Set();
  for (const [i, o] of (g.obligations ?? []).entries()) {
    const at = `gangs["${g.id}"].obligations[${i}]`;
    if (!o.id) err(`${at}.id: required`);
    else if (seen.has(o.id)) err(`${at}.id: duplicate "${o.id}"`);
    else seen.add(o.id);
    if (!o.what) err(`${at}.what: required — one line saying what is owed`);
    if (!Number.isFinite(o.amount) || o.amount <= 0) {
      err(`${at}.amount: expected a positive number of credits a cycle`);
    }
    if (!Number.isInteger(o.from) || o.from < 1) {
      err(`${at}.from: required — the first cycle it falls due`);
    }
    if (o.to != null && (!Number.isInteger(o.to) || o.to < o.from)) {
      err(`${at}.to: the last cycle it falls due, and not before the first`);
    }
  }
}

/* --- adversaries ---

   What is down there that is not a gang. It holds no ground and earns
   nothing, so almost none of the gang checks apply; what it does have
   is a name, a sheet and the pieces that come off it, and those pieces
   are held out of the archeotech roll so the dice cannot hand them out
   as well. --- */
const adversaryIds = new Set();
for (const [i, a] of (data.adversaries ?? []).entries()) {
  const at = `adversaries[${i}]`;
  if (!a.id) err(`${at}.id: required`);
  else if (adversaryIds.has(a.id)) err(`${at}.id: duplicate "${a.id}"`);
  else adversaryIds.add(a.id);
  if (gangIds.has(a.id)) err(`${at}.id: "${a.id}" is already a gang`);
  if (!a.name) err(`${at}.name: required`);
  for (const p of a.prize ?? []) {
    const piece = (data.archeotech ?? []).find((x) => x.id === p);
    if (!piece) err(`${at}.prize: no archeotech with id "${p}"`);
    else if (piece.roll != null) {
      err(`${at}.prize: "${p}" is also on the archeotech roll as ${piece.roll}, so it can be found twice`);
    }
  }
  if (a.roster) {
    let roster;
    try {
      roster = JSON.parse(readFileSync(a.roster, 'utf8'));
    } catch (e) {
      err(`${at}.roster: cannot read ${a.roster} — ${e.message}`);
      roster = null;
    }
    if (roster) {
      if (roster.adversary !== a.id) {
        err(`${a.roster}: says it belongs to "${roster.adversary}", but ${a.id} points at it`);
      }
      if (roster.gang != null) err(`${a.roster}.gang: an adversary sheet is not a gang sheet`);
      const models = roster.fighters ?? [];
      if (!Array.isArray(models)) err(`${a.roster}.fighters: expected an array`);
      else {
        const seen = new Set();
        for (const [j, m] of models.entries()) {
          const mt = `${a.roster}.fighters[${j}]`;
          if (!m.name) err(`${mt}.name: required`);
          if (m.id == null) err(`${mt}.id: required`);
          else if (seen.has(m.id)) err(`${mt}.id: duplicate "${m.id}"`);
          else seen.add(m.id);
          if (!Array.isArray(m.stats) || m.stats.length !== 13) {
            err(`${mt}.stats: expected 13 characteristics, got ${Array.isArray(m.stats) ? m.stats.length : typeof m.stats}`);
          }
          /* Nothing down there is bought, so a price on one is a
             category error rather than a number that is wrong. */
          if (m.rating != null) err(`${mt}.rating: whatever is down there was not bought`);
          if (m.xp != null) err(`${mt}.xp: whatever is down there does not advance`);
        }
        if (!models.length) warn(`${a.roster}: no models on the sheet`);
      }
    }
  }
}

/* --- challenges: issued, not yet settled --- */
const innerIds = new Set(territories.filter((t) => t.section === 'inner').map((t) => t.id));
for (const [i, c] of (data.challenges ?? []).entries()) {
  const at = `challenges[${i}]`;
  if (!gangIds.has(c.challenger)) err(`${at}.challenger: unknown gang id "${c.challenger}"`);
  if (c.defender != null && !gangIds.has(c.defender)) err(`${at}.defender: unknown gang id "${c.defender}"`);
  /* An adversary is whatever is down there that is not a gang. It
     stands in the defender's place, so having both is a contradiction
     about who the fight is actually against. */
  if (c.adversary != null) {
    if (typeof c.adversary !== 'string' || !c.adversary.trim()) {
      err(`${at}.adversary: expected a name for whatever is answering`);
    } else if (!adversaryIds.has(c.adversary)) {
      err(`${at}.adversary: unknown adversary id "${c.adversary}"`);
    }
    if (c.defender) err(`${at}.adversary: set alongside a defender gang, so the other side is named twice`);
  }
  if (c.status && c.status !== 'open' && c.status !== 'settled') {
    err(`${at}.status: expected "open" or "settled", got ${JSON.stringify(c.status)}`);
  }
  if (c.status === 'settled' && !c.battle) warn(`${at}: settled with no battle to point at`);
  if (c.battle && !(data.battles ?? []).some((b) => b.id === c.battle)) {
    err(`${at}.battle: no log entry with id "${c.battle}"`);
  }
  const stake = c.kind === 'expedition' ? c.target : c.territory;
  if (!stake) err(`${at}: no stake — an expedition needs a target, a challenge needs a territory`);
  else if (!terrIds.has(stake)) err(`${at}: unknown territory id "${stake}"`);
  if (c.kind === 'expedition' && stake && !innerIds.has(stake)) {
    err(`${at}.target: "${stake}" is not in the deep`);
  }
  /* A call can be filed against one gang and answered by another, which
     is what `calledOn` records. It is only meaningful if somebody else
     actually turned up, so it needs a defender that is not itself. */
  if (c.calledOn != null) {
    if (!gangIds.has(c.calledOn)) err(`${at}.calledOn: unknown gang id "${c.calledOn}"`);
    if (!c.defender) err(`${at}.calledOn: set, but nobody is down as the defender`);
    else if (c.calledOn === c.defender) {
      err(`${at}.calledOn: same gang as the defender, so nobody stood down`);
    }
    if (c.calledOn === c.challenger) {
      err(`${at}.calledOn: a gang cannot file a call against itself`);
    }
  }
}

/* --- archeotech --- */
const relicIds = new Set();
for (const [i, r] of (data.archeotech ?? []).entries()) {
  const at = `archeotech[${i}]`;
  if (!r.id) err(`${at}: no id`);
  else if (relicIds.has(r.id)) err(`${at}: duplicate id "${r.id}"`);
  else relicIds.add(r.id);
  if (!r.name) err(`${at} (${r.id}): no name`);
  if (r.holder != null && !gangIds.has(r.holder)) {
    err(`${at} (${r.id}).holder: unknown gang id "${r.holder}"`);
  }
  if (r.roll != null && (!Number.isInteger(r.roll) || r.roll < 1)) {
    err(`${at} (${r.id}).roll: expected a whole number from 1 up`);
  }
  /* A piece comes off the table the day somebody carries it out of the
     deep, so a holder and a roll together is a piece that was never
     struck off. */
  if (r.roll != null && r.holder != null) {
    err(`${at} (${r.id}): held by ${r.holder} but still on the table ` +
        `— a piece that has been taken has no roll`);
  }
  if (r.value == null) {
    warn(`${at} (${r.id}): no value \u2014 nobody can trade or rate a piece worth nothing`);
  } else if (!Number.isInteger(r.value) || r.value < 0) {
    err(`${at} (${r.id}).value: expected whole credits`);
  }
  if (!r.effect && !r.profile) warn(`${at} (${r.id}): neither a profile nor an effect`);
  if (r.profile && r.profile.lethality != null && typeof r.profile.lethality !== 'number') {
    err(`${at} (${r.id}).profile.lethality: must be a number`);
  }
}

/* The table is exactly what is still down there, numbered from one with
   no gaps, and the die is however many that is. It used to be eleven
   pieces on 2d6 with a dead number left behind every time a gang took
   something, which is why this check used to tolerate holes and count
   them against the pieces held back. It does not any more: the
   arbitrator renumbers after every find, so a gap is a mistake and two
   pieces on one number is a roll nobody can settle. */
{
  const seen = new Map();
  for (const r of data.archeotech ?? []) {
    if (r.roll == null) continue;
    if (seen.has(r.roll)) err(`archeotech: "${r.id}" and "${seen.get(r.roll)}" both sit on a roll of ${r.roll}`);
    else seen.set(r.roll, r.id);
  }
  const missing = [];
  for (let n = 1; n <= seen.size; n++) if (!seen.has(n)) missing.push(n);
  if (missing.length) {
    warn(`archeotech: ${seen.size} piece(s) on the table but ` +
         `${missing.join(', ')} unaccounted for ` +
         `— renumber what is left from 1 to ${seen.size}`);
  }
}

/* --- honours ---

   The arbitrator's own list. A fighter has to exist on the roster it is
   written against, because an honour nobody can look up is just a line. */
function checkHonours(rosterNames) {
  const battleIds = new Set((data.battles ?? []).map((b) => b.id));
  const seen = new Set();
  for (const [i, o] of (data.honours ?? []).entries()) {
    const at = `honours[${i}]`;
    if (!o.id) err(`${at}.id: required`);
    else if (seen.has(o.id)) err(`${at}.id: duplicate "${o.id}"`);
    else seen.add(o.id);

    if (!gangIds.has(o.gang)) err(`${at}.gang: unknown gang id "${o.gang}"`);
    if (!o.fighter) err(`${at}.fighter: required`);
    else {
      const names = rosterNames.get(o.gang);
      if (names && names.size && !names.has(o.fighter)) {
        err(`${at}.fighter: "${o.fighter}" is not on ${o.gang}\u2019s sheet`);
      }
    }
    if (!o.what) err(`${at}.what: required \u2014 an honour has to say why`);
    if (!Number.isInteger(o.cycle) || o.cycle < 1) {
      err(`${at}.cycle: required \u2014 the board is read in campaign time`);
    }
    if (o.battle && !battleIds.has(o.battle)) {
      err(`${at}.battle: unknown battle id "${o.battle}"`);
    }
  }
}

/* What a gang did with a fighter between games. One entry per fighter per
   action: a fighter who trained and shopped in the same cycle has two. */
function checkEndOfCycle(rosterNames) {
  const seen = new Set();
  for (const [i, e] of (data.endOfCycle ?? []).entries()) {
    const at = `endOfCycle[${i}]`;
    if (!e.id) err(`${at}.id: required`);
    else if (seen.has(e.id)) err(`${at}.id: duplicate "${e.id}"`);
    else seen.add(e.id);

    if (!gangIds.has(e.gang)) err(`${at}.gang: unknown gang id "${e.gang}"`);
    if (!e.fighter) err(`${at}.fighter: required`);
    else {
      const names = rosterNames.get(e.gang);
      if (names && names.size && !names.has(e.fighter)) {
        err(`${at}.fighter: "${e.fighter}" is not on ${e.gang}\u2019s sheet`);
      }
    }
    if (!e.action) err(`${at}.action: required \u2014 say what they did`);
    if (!Number.isInteger(e.cycle) || e.cycle < 1) {
      err(`${at}.cycle: required \u2014 actions are read in campaign time`);
    } else if (data.campaign?.cycle != null && e.cycle > data.campaign.cycle) {
      err(`${at}.cycle: ${e.cycle} is after the campaign\u2019s own cycle ${data.campaign.cycle}`);
    }
    if (e.xp != null && (!Number.isInteger(e.xp) || e.xp < 0)) {
      err(`${at}.xp: expected whole experience, got ${JSON.stringify(e.xp)}`);
    }
    if (e.notes != null && typeof e.notes !== 'string') {
      err(`${at}.notes: expected a line of text`);
    }
  }
}

/* --- gear ---

   What a gang came away with that was not money. A line is either a
   piece of ordinary kit with a count, or an archeotech id — and an
   archeotech line carries no name of its own, because the piece already
   has one and the holder written on it is what says who has it. The two
   have to agree, or the same object is in two places at once. */
function checkGear(at, gangId, gear) {
  if (gear == null) return;
  if (!Array.isArray(gear)) {
    err(`${at}.gear: expected a list of lines, not ${typeof gear}`);
    return;
  }
  for (const [j, g] of gear.entries()) {
    const w = `${at}.gear[${j}]`;
    const qty = g.qty == null ? 1 : g.qty;
    if (g.item && g.piece) {
      err(`${w}: names both an item and an archeotech piece — pick one`);
    } else if (g.piece) {
      const piece = (data.archeotech ?? []).find((r) => r.id === g.piece);
      if (!piece) err(`${w}.piece: unknown archeotech id "${g.piece}"`);
      /* Two gangs can legitimately write a line about one piece: the one
         that dug it up, which "foundBy" remembers once it moves on, and
         the one that has it now. Anybody else naming it is a typo. */
      else if (qty > 0 && gangId !== piece.holder &&
               gangId !== (piece.foundBy ?? piece.holder)) {
        const found = piece.foundBy ?? piece.holder;
        err(`${w}.piece: "${g.piece}" went to ${gangId}, but the piece says ` +
            `${found ?? 'nobody'} found it and ${piece.holder ?? 'nobody'} holds it`);
      } else if (qty < 0 && piece.holder === gangId) {
        err(`${w}.piece: "${g.piece}" is written off ${gangId}, but the piece ` +
            `still says they are holding it`);
      }
    } else if (!g.item) {
      err(`${w}: needs an item name or an archeotech piece`);
    }
    if (g.value != null && (!Number.isInteger(g.value) || g.value < 0)) {
      err(`${w}.value: expected whole credits apiece`);
    }
    if (g.value != null && g.piece) {
      err(`${w}.value: an archeotech piece is worth what the piece says it is`);
    }
    if (g.qty != null && (!Number.isInteger(g.qty) || g.qty === 0)) {
      err(`${w}.qty: expected a whole number in, or negative out`);
    }
  }
}

const rosterNames = new Map();

/* --- rosters ---

   A roster lives in its own file so a fighter edit never rewrites the map.
   The gang record points at it with "roster"; the file is checked here as
   part of the same run, because a roster that will not parse is a roster
   nobody sees. */
{
  const STAT_COUNT = 13;
  /* One of these has to appear in a fighter's keywords, or the roster
     summary has nothing to count them as. The rest of the list is free. */
  const RANKS = new Set([
    'Leader', 'Champion', 'Ganger', 'Prospect', 'Juve',
    'Brute', 'Beast', 'Hybrid', 'Hanger-on'
  ]);

  for (const g of data.gangs ?? []) {
    if (!g.roster) continue;
    let roster;
    try {
      roster = JSON.parse(readFileSync(g.roster, 'utf8'));
    } catch (e) {
      err(`gang "${g.id}".roster: cannot read ${g.roster} — ${e.message}`);
      continue;
    }

    if (roster.gang !== g.id) {
      err(`${g.roster}: says it belongs to "${roster.gang}", but ${g.id} points at it`);
    }

    const fighters = roster.fighters ?? [];
    if (!Array.isArray(fighters)) {
      err(`${g.roster}.fighters: expected an array`);
      continue;
    }

    const seen = new Set();
    let rating = 0;
    for (const [i, f] of fighters.entries()) {
      const at = `${g.roster}.fighters[${i}]`;
      if (!f.name) err(`${at}.name: required`);
      if (f.id == null) err(`${at}.id: required`);
      else if (seen.has(f.id)) err(`${at}.id: duplicate "${f.id}"`);
      else seen.add(f.id);

      if (f.xp != null && (!Number.isInteger(f.xp) || f.xp < 0)) {
        err(`${at}.xp: expected whole experience, got ${JSON.stringify(f.xp)}`);
      }
      if (f.name) {
        if (!rosterNames.has(g.id)) rosterNames.set(g.id, new Set());
        rosterNames.get(g.id).add(f.name);
      }

      if (!Array.isArray(f.keywords) || !f.keywords.length) {
        err(`${at}.keywords: expected the fighter's keyword list`);
      } else if (!f.keywords.some((k) => RANKS.has(k))) {
        warn(`${at}.keywords: none of them is a rank, so the summary cannot count them`);
      }
      if (!Number.isInteger(f.rating) || f.rating < 0) {
        err(`${at}.rating: expected whole credits, got ${JSON.stringify(f.rating)}`);
      } else {
        rating += f.rating;
      }
      if (!Array.isArray(f.stats) || f.stats.length !== STAT_COUNT) {
        err(`${at}.stats: expected ${STAT_COUNT} values, M through Int`);
      }
      for (const [n, w] of (f.weapons ?? []).entries()) {
        if (!w.name) err(`${at}.weapons[${n}].name: required`);
        if (w.traits != null && !Array.isArray(w.traits)) {
          err(`${at}.weapons[${n}].traits: expected an array`);
        }
      }
      for (const k of ['skills', 'rules', 'wargear']) {
        if (f[k] != null && !Array.isArray(f[k])) err(`${at}.${k}: expected an array`);
      }
    }

    /* The balance rule. A gang is allowed as many champions, brutes and
       hangers-on as it has ordinary bodies to go round them, and not one
       more: the heavy side has to be equal to the light side or smaller.
       A leader counts as a model without any of those subtypes, so the
       leader is on the light side however the sheet words it. Anything
       else with none of those keywords is light too, beasts and pets
       included, because they are still somebody to put on the board. */
    const HEAVY = new Set(['Champion', 'Brute', 'Hanger-on']);
    let heavy = 0;
    let light = 0;
    for (const f of fighters) {
      const kw = f.keywords ?? [];
      if (!kw.includes('Leader') && kw.some((k) => HEAVY.has(k))) heavy += 1;
      else light += 1;
    }
    if (fighters.length && heavy > light) {
      warn(`${g.roster}: ${heavy} champions/brutes/hangers-on against ` +
           `${light} ordinary fighter(s) \u2014 the heavy side has to be the smaller one`);
    }

    /* The sheet and the gang record are two copies of one number, so say
       when they stop agreeing rather than letting the site do it. */
    /* An alliance is paid for out of stash and counts toward the gang
       rating for as long as it holds, so it is part of the sum the gang
       record has to match. It is not a fighter and does not belong on
       one: breaking the alliance takes the whole line off at once. */
    const allied = roster.alliance ? (roster.alliance.value || 0) : 0;
    rating += allied;
    if (g.rating != null && fighters.length && g.rating !== rating) {
      warn(`${g.roster}: fighters` + (allied ? ` and the alliance` : '') + ` add up to ${rating}, gang record says ${g.rating}`);
    }
  }
}

/* An accord names two gangs, a stretch of the campaign and what was
   agreed. The phase has to be one the plan actually has, or it would
   never expire. */
{
  const phaseIds = new Set((data.campaign?.phases ?? []).map((p) => p.id));
  const ids = new Set();
  for (const [i, a] of (data.accords ?? []).entries()) {
    const at = `accords[${i}]`;
    if (!a.id) err(`${at}.id: required`);
    else if (ids.has(a.id)) err(`${at}.id: duplicate "${a.id}"`);
    else ids.add(a.id);
    /* One-sided: a grantor lets a grantee do something. Mutual: two sides
       and no direction. Either shape, but not neither and not both. */
    const sides = a.between ?? [a.grantor, a.grantee].filter(Boolean);
    if (a.between && (a.grantor || a.grantee)) {
      err(`${at}: has both "between" and a grantor/grantee \u2014 pick one shape`);
    }
    if (sides.length !== 2) {
      err(`${at}: an agreement is between two gangs, got ${sides.length}`);
    }
    for (const id of sides) {
      if (!gangIds.has(id)) err(`${at}: unknown gang id "${id}"`);
    }
    if (sides.length === 2 && sides[0] === sides[1]) {
      err(`${at}: a gang cannot make an agreement with itself`);
    }
    if (!Number.isInteger(a.from) || a.from < 1) {
      err(`${at}.from: required \u2014 the cycle it starts, in campaign time`);
    }
    if (!a.phase) err(`${at}.phase: required \u2014 the phase it runs to the end of`);
    else if (!phaseIds.has(a.phase)) {
      err(`${at}.phase: no phase "${a.phase}" in the plan`);
    }
    if (!a.what) err(`${at}.what: required \u2014 one line saying what was agreed`);
  }
}

/* The dead were on the sheet when the thing happened, so every check that
   wants a roster name takes them too. Merged in here, once, rather than
   taught to each check separately. */
for (const [i, f] of (data.fallen ?? []).entries()) {
  const at = `fallen[${i}]`;
  if (!f.fighter) err(`${at}.fighter: required \u2014 name the dead`);
  if (!f.gang) err(`${at}.gang: required \u2014 whose fighter it was`);
  else if (!gangIds.has(f.gang)) err(`${at}.gang: unknown gang id "${f.gang}"`);
  if (!Number.isInteger(f.cycle) || f.cycle < 1) {
    err(`${at}.cycle: required \u2014 when they died, in campaign time`);
  }
  if (!f.what) err(`${at}.what: required \u2014 one line saying how`);
  if (f.gang && f.fighter) {
    const live = rosterNames.get(f.gang);
    if (live && live.has(f.fighter)) {
      err(`${at}: "${f.fighter}" is dead and still on ${f.gang}\u2019s sheet`);
    }
    if (!rosterNames.has(f.gang)) rosterNames.set(f.gang, new Set());
    rosterNames.get(f.gang).add(f.fighter);
  }
}

/* A piece that names a bearer names somebody real. The rosters have just
   been read, so this is the one place the two can be checked against
   each other. */
for (const r of data.archeotech ?? []) {
  if (!r.bearer) continue;
  if (!r.holder) {
    err(`archeotech (${r.id}).bearer: named "${r.bearer}", but no gang holds the piece`);
    continue;
  }
  const names = rosterNames.get(r.holder);
  if (names && !names.has(r.bearer)) {
    warn(`archeotech (${r.id}): "${r.bearer}" is not a name on ${r.holder}'s roster`);
  }
}

/* --- ledger ---

   Money that did not come out of a battle. A battle's rewards are not
   repeated here; writing one down twice would quietly double it, so an
   entry that names a battle is rejected. */
{
  const seen = new Set();
  for (const [i, e] of (data.ledger ?? []).entries()) {
    const at = `ledger[${i}]`;
    if (!e.id) err(`${at}.id: required`);
    else if (seen.has(e.id)) err(`${at}.id: duplicate "${e.id}"`);
    else seen.add(e.id);

    if (!gangIds.has(e.gang)) err(`${at}.gang: unknown gang id "${e.gang}"`);
    if (e.amount == null && e.gear == null) {
      err(`${at}: carries neither credits nor gear, so nothing moved`);
    }
    if (e.amount != null && !Number.isInteger(e.amount)) {
      err(`${at}.amount: expected whole credits, in or negative out`);
    }
    checkGear(at, e.gang, e.gear);
    if (!e.what) err(`${at}.what: required — one line saying where it came from`);
    if (!Number.isInteger(e.cycle) || e.cycle < 1) {
      err(`${at}.cycle: required — the stash is read in campaign time`);
    }
    if (e.date && !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) err(`${at}.date: expected YYYY-MM-DD`);
    if (e.battle) {
      err(`${at}.battle: a battle's payout belongs on the battle, not here`);
    }
  }
}

/* --- a battle record: one entry per gang that turned up ---

   Credits arrive as up to three fields and every count is a whole number
   of models or points, because the site adds them up rather than printing
   them. A battle nobody played carries no combat numbers: there was no
   game to take anything out of. */
const REWARD_COUNTS = ['primary', 'sidejob', 'credits', 'xp', 'takedowns', 'outOfAction'];
const REWARD_COMBAT = ['xp', 'takedowns', 'outOfAction'];

function checkRecord(at, b, r) {
  for (const k of REWARD_COUNTS) {
    if (r[k] === undefined || r[k] === null) continue;
    if (!Number.isInteger(r[k]) || r[k] < 0) {
      err(`${at}.${k}: expected a whole count, got ${JSON.stringify(r[k])}`);
    }
  }
  if (b.played === false) {
    for (const k of REWARD_COMBAT) {
      if (r[k]) err(`${at}.${k}: "${b.id}" was never played, so nothing happened in it`);
    }
  }
  if (r.notes != null && typeof r.notes !== 'string') err(`${at}.notes: expected a line of text`);
  for (const [j, f] of (r.fighters ?? []).entries()) {
    const fat = `${at}.fighters[${j}]`;
    if (!f.fighter) err(`${fat}.fighter: required — name the fighter off the roster`);
    if (f.xp != null && (!Number.isInteger(f.xp) || f.xp < 0)) {
      err(`${fat}.xp: expected whole experience, got ${JSON.stringify(f.xp)}`);
    }
    if (f.outOfAction != null && typeof f.outOfAction !== 'boolean') {
      err(`${fat}.outOfAction: true or false — a count belongs on the gang's record`);
    }
    /* A fighter who died in the game went out of action in it first:
       that is the body the other side counts, and leaving it off would
       quietly take one off their takedowns. The name also has to be in
       the fallen list, which is the one place that says a name off the
       sheet is dead rather than mistyped. */
    if (f.died != null && typeof f.died !== 'boolean') {
      err(`${fat}.died: true or false`);
    }
    if (f.died && !f.outOfAction) {
      err(`${fat}.died: "${f.fighter}" died in "${b.id}" but is not down as ` +
          `out of action in it, so the other side is short a body`);
    }
    if (f.died && !(data.fallen ?? []).some((x) =>
          x.gang === r.gang && x.fighter === f.fighter)) {
      err(`${fat}.died: "${f.fighter}" died in "${b.id}" and is not in the ` +
          `fallen list`);
    }
    /* The book pays an objective once per model per battle, so there is
       nothing a number could say that true does not. */
    if (f.objective != null && f.objective !== true) {
      err(`${fat}.objective: true, or leave it off — it is paid once a battle`);
    }
    if (f.objective && !(f.xp > 0)) {
      err(`${fat}.objective: scored an objective but no experience for it`);
    }
    if (b.played === false && (f.xp || f.outOfAction)) {
      err(`${fat}: "${b.id}" was never played, so nobody did anything in it`);
    }
  }
  if ((b.participants ?? []).length && !(b.participants ?? []).includes(r.gang)) {
    err(`${at}.gang: "${r.gang}" is not down as having turned up to "${b.id}"`);
  }
}

/* Both sides of a two-gang game count the same bodies from opposite ends:
   what one side took out is what the other side lost. A mismatch is worth
   a look but not an error — a model can go down without being put down. */
/* A gang's record carries the totals; the per-fighter lines are the same
   game told one model at a time. They are allowed to disagree — a gang can
   earn experience no fighter is credited with, and a model can go down
   without an enemy putting it there — but a disagreement is worth a look. */
function checkCrew(b, rosters) {
  for (const r of b.rewards ?? []) {
    const crew = r.fighters ?? [];
    if (!crew.length) continue;

    const xp = crew.reduce((n, f) => n + (f.xp ?? 0), 0);
    if (r.xp != null && xp !== r.xp) {
      warn(`${b.id}: ${r.gang} is down for ${r.xp} XP but the fighters add up to ${xp}`);
    }
    /* A report can count a body without naming it. The oldest games in
       the log came in as totals, the logs behind them are gone, and a
       name invented now would be worse than the gap: so a reward may say
       how many casualties it never named, and that closes the sum
       without putting the mark on anybody. It is a gap on the record,
       not a gap in the record. */
    const down = crew.filter((f) => f.outOfAction).length;
    const nameless = r.unnamed ?? 0;
    if (!Number.isInteger(nameless) || nameless < 0) {
      err(`${b.id}: ${r.gang}.unnamed: expected a whole count of casualties nobody named`);
    }
    if (r.outOfAction != null && down + nameless !== r.outOfAction) {
      warn(`${b.id}: ${r.gang} is down for ${r.outOfAction} out of action but ` +
           `${down} marked` + (nameless ? ` and ${nameless} unnamed` : ''));
    }

    /* The gang's takedowns are the total; the fighters' are who did it.
       Fewer credited than counted is ordinary — nobody always knows who
       landed the shot — but more credited than counted cannot be. */
    const kills = crew.reduce((n, f) => n + (f.takedowns ?? 0), 0);
    if (r.takedowns != null && kills > r.takedowns) {
      warn(`${b.id}: ${r.gang} took out ${r.takedowns} but the fighters are credited with ${kills}`);
    }

    const names = rosters.get(r.gang);
    if (!names) continue;
    for (const f of crew) {
      if (f.fighter && !names.has(f.fighter)) {
        warn(`${b.id}: "${f.fighter}" is not a name on ${r.gang}'s roster`);
      }
    }
  }
}

function checkBodies(b) {
  const rs = (b.rewards ?? []).filter((r) => r.takedowns != null || r.outOfAction != null);
  if ((b.participants ?? []).length !== 2 || rs.length !== 2) return;
  const [x, y] = rs;
  /* Only one direction of this is wrong. A gang cannot take out more
     fighters than the other gang lost, so takedowns above the other
     side's casualties is an error in one report or the other.

     Fewer is ordinary, and it is the N26 core rules that make it so,
     not a house call: a fighter can be seriously injured, stay on the
     board, and then bleed out or fail to recover. They are out of
     action and nobody is credited with putting them there, because
     nobody did. The gang that lost them counts the body; the gang
     across the table counts no scalp. That is not a hole in the
     record, so it no longer warns. */
  for (const [p, q] of [[x, y], [y, x]]) {
    if (p.takedowns != null && q.outOfAction != null && p.takedowns > q.outOfAction) {
      warn(`${b.id}: ${p.gang} took out ${p.takedowns} but ${q.gang} only lost ${q.outOfAction}`);
    }
  }
}

/* --- battles --- */
for (const [i, b] of (data.battles ?? []).entries()) {
  for (const r of b.rewards ?? []) {
    if (!gangIds.has(r.gang)) err(`battles[${i}] (${b.id}).rewards: unknown gang id "${r.gang}"`);
    if (r.credits != null && typeof r.credits !== 'number') {
      err(`battles[${i}] (${b.id}).rewards: credits must be a number`);
    }
    if (r.rep != null && typeof r.rep !== 'number') {
      err(`battles[${i}] (${b.id}).rewards: rep must be a number`);
    }
    checkGear(`battles[${i}] (${b.id}).rewards[${r.gang}]`, r.gang, r.gear);
    checkRecord(`battles[${i}] (${b.id}).rewards[${r.gang}]`, b, r);
  }
  checkBodies(b);
  checkCrew(b, rosterNames);
  if (!Number.isInteger(b.cycle) || b.cycle < 1) {
    err(`battles[${i}] (${b.id}).cycle: required — the log is read in campaign time, not by date`);
  } else if (data.campaign?.cycle != null && b.cycle > data.campaign.cycle) {
    err(`battles[${i}] (${b.id}).cycle: ${b.cycle} is after the campaign's own cycle ${data.campaign.cycle}`);
  }
  if (b.played != null && typeof b.played !== 'boolean') {
    err(`battles[${i}] (${b.id}): played must be true or false`);
  }
  const at = `battles[${i}]`;
  if (b.date && !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) err(`${at}.date: expected YYYY-MM-DD`);
  if (b.territory && !terrIds.has(b.territory)) err(`${at}.territory: unknown id "${b.territory}"`);
  if (b.winner != null && !gangIds.has(b.winner)) err(`${at}.winner: unknown gang id "${b.winner}"`);
  for (const p of b.participants ?? []) {
    if (!gangIds.has(p)) err(`${at}.participants: unknown gang id "${p}"`);
  }
}

checkHonours(rosterNames);
checkEndOfCycle(rosterNames);

/* --- campaign shape: a gang with charted ground needs a settlement on it.
   A gang that holds nothing charted is playing by its own rules, so the
   check would only ever be noise for it. --- */
for (const g of gangs.filter((g) => !g.hidden)) {
  const owned = territories.filter((t) => t.owner === g.id && t.section === 'outer');
  if (owned.length && !owned.some((t) => t.settlement)) {
    warn(`gang "${g.id}" holds charted ground but no settlement on it`);
  }
}

/* --- campaign shape: two starting and three unclaimed territories per player.
   A setup check only. Once ground starts changing hands the counts are
   supposed to drift, so the first logged result retires it. --- */
if (!(data.battles ?? []).length) {
  const players = gangs.length;
  const held = territories.filter((t) => t.owner).length;
  const open = territories.length - held;
  if (held !== players * 2) {
    warn(`${held} held territories for ${players} players; two each would be ${players * 2}`);
  }
  if (open !== players * 3) {
    warn(`${open} unclaimed territories for ${players} players; three each would be ${players * 3}`);
  }
}

/* --- report --- */
for (const w of warnings) console.warn(`WARN  ${w}`);
for (const e of errors) console.error(`FAIL  ${e}`);

if (errors.length) {
  console.error(`\n${errors.length} error(s) in ${path}.`);
  process.exit(1);
}

const planned = (data.campaign?.phases ?? []).reduce((t, p) => t + (p.cycles ?? 0), 0);
console.log(
  `OK    ${path}: cycle ${data.campaign?.cycle ?? '?'} of ${planned}, ${gangs.length} gangs, ${outerCount} charted (${settlements} settlements), ` +
  `${innerCount} deep holdings, ${(data.gateways ?? []).length} ways in, ` +
  `${(data.battles ?? []).length} battles` +
  (warnings.length ? ` (${warnings.length} warning(s))` : '')
);
