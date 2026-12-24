/* One-off generator for the two-section sector map.
   Builds a weighted Voronoi (power) tessellation so territories read as
   countries sharing borders, not nodes on a graph, and so every tile comes
   out about the same size. Emits data/campaign.json. */
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

/* The charted section is one band: all twenty-two holdings, held and
   unclaimed alike, sit on a single ring around the deep. Tile sizes are
   levelled by the relaxation further down, so no territory reads as more
   important than another just because of where its seed landed. */
const CX = 820, CY = 720;
const BOUND_RX = 740, BOUND_RY = 560;   // sector outline

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261108);
const jit = (amp) => (rnd() - 0.5) * 2 * amp;
const r2 = (n) => Math.round(n * 100) / 100;

/* ---------- sector outline: a district, not an oval ----------

   The outline is the intersection of sixteen half-planes whose normals sit on
   sixteenths of a turn. Every wall therefore runs on one of sixteen bearings
   and the perimeter comes out as long straight runs meeting at blunt corners,
   which reads as a district boundary rather than a circle. Some half-planes
   are pushed out of reach, so their neighbours merge into one long wall and
   the sector loses its even, rounded sides. */

const WALLS = Number(process.env.WALLS ?? 10);
const WALL_PHASE = 0.21;      // rotate the whole set off the axes
const WALL_SLACK = Number(process.env.WALL_SLACK ?? 0.24);     // how much a wall may sit in or out
const WALL_DROP = Number(process.env.WALL_DROP ?? 0.14);       // chance a wall is pushed out of reach entirely

function clipLine(poly, nx, ny, h) {
  /* keep the side where p . n <= h */
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = a[0] * nx + a[1] * ny - h, db = b[0] * nx + b[1] * ny - h;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

let hull = [[CX - 3000, CY - 3000], [CX + 3000, CY - 3000], [CX + 3000, CY + 3000], [CX - 3000, CY + 3000]];
for (let i = 0; i < WALLS; i++) {
  const a = (i / WALLS) * Math.PI * 2 + WALL_PHASE;
  const nx = Math.cos(a), ny = Math.sin(a);
  const support = Math.hypot(BOUND_RX * nx, BOUND_RY * ny);
  const gain = 1 / Math.cos(Math.PI / WALLS);   // keep the area the corners would cost
  const f = rnd() < WALL_DROP ? 1.9 : gain * (1 - WALL_SLACK + rnd() * WALL_SLACK * 1.6);
  hull = clipLine(hull, nx, ny, CX * nx + CY * ny + support * f);
}
const boundary = dedupe(hull);

/* ---------- polygon helpers ---------- */

function clipHalfPlane(poly, si, sj) {
  /* keep points at least as close to si as to sj */
  const mx = (si[0] + sj[0]) / 2, my = (si[1] + sj[1]) / 2;
  const nx = sj[0] - si[0], ny = sj[1] - si[1];
  const side = (p) => (p[0] - mx) * nx + (p[1] - my) * ny;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = side(a), db = side(b);
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function dedupe(poly) {
  const out = [];
  for (const p of poly) {
    const q = [r2(p[0]), r2(p[1])];
    const last = out[out.length - 1];
    if (!last || Math.abs(last[0] - q[0]) > 0.01 || Math.abs(last[1] - q[1]) > 0.01) out.push(q);
  }
  while (out.length > 1) {
    const a = out[0], b = out[out.length - 1];
    if (Math.abs(a[0] - b[0]) <= 0.01 && Math.abs(a[1] - b[1]) <= 0.01) out.pop();
    else break;
  }
  return out;
}

function centroid(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-6) return [poly[0][0], poly[0][1]];
  return [r2(cx / (6 * a)), r2(cy / (6 * a))];
}

const ptKey = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
const edgeKey = (a, b) => {
  const ka = ptKey(a), kb = ptKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
};

/* ---------- what each kind of ground does to a fight ----------

   A territory card carries a battlefield effect that applies in any
   battle where that ground is the stake. It belongs to the kind of
   ground rather than to the holding, so it is written down once per
   type here and hung on the territory at emit: every Mine Workings in
   the Reach raises the same dust, and nobody has to remember to copy
   it onto the next one somebody charts.

   A Settlement has no battlefield effect printed on its card and is
   not in this table. A holding that sets its own `effect` keeps it:
   the house territories are not on these pages. */
const BATTLEFIELD = {
  'Bullet Den':       'Plentiful Ammo: once per round each gang may perform a Reload action as a free action.',
  'Mess Shack':       'Well Fed: all models increase their Leadership characteristic by 1.',
  'Rogue Doc Shop':   'Supplies Everywhere: when a fighter offers assistance, add two Injury dice instead of one.',
  'Fence Hangout':    'Scrapper’s Delight: gangs gain an additional D3x10 credits for completing their side job.',
  'Drinking Hole':    'Bar Brawl: no ranged weapons may be used during the first round.',
  'Bounty Den':       'Bounty Board: each player generates an additional side job.',
  'Generatorium':     'Power Glow: the Visibility (X") rule has no effect.',
  'Corpse Farm':      'Paid in Kind: gangs earn 10 credits for each enemy model they take out of action.',
  'Tunnels':          'Twisting Tunnels: the Tunnel Warfare rule is in effect.',
  'Tech Bazaar':      'Mind the Merchandise: weapons with the Blast (3"/5") and Template traits may not be used during the first round.',
  'Promethium Cache': 'Plentiful Promethium: every weapon with the Blaze (X+) trait increases X by 1, so Blaze (5+) becomes Blaze (4+).',
  'Collapsed Dome':   'Dangerous Footing: a natural 1 on an Agility test deals the model making it an additional Str -, AP -, D1 hit that automatically wounds, with no saves allowed.',
  'Mine Workings':    'Mine Dust Clouds: the Visibility (18") rule is in effect.',
  'Bone Shrine':      'Revered Shrine: the defender places a marker within 6" of the centre of the battlefield. Fighters earn experience for controlling the shrine as if it were an objective.',
  'Gambling Den':     'Fortune Favours the Bold: each player may re-roll one dice, once per player per battle.',
  'Synth Still':      'Toxic Vats: increase the AP of every weapon with the Toxin (X+) trait by 1.',
  'Old Ruins':        'Scattered Debris: models at a weapon’s long range and not in cover increase their Save characteristic by 1.',
  'Fighting Pit':     'Playing to the Crowd: a model earns an additional 1 XP when a close combat attack of theirs leaves an enemy model seriously injured or damaged, or takes one out of action.'
};

/* ---------- the outer section: 22 holdings in ring order ---------- */

const outer = [
  { id: 'sumptown',           name: 'Sumptown',               type: 'Settlement',            owner: 'sumptown',             settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'Barge wharves and a century of silt. Everything coming down from above lands here first.' },
  { id: 'the-brood-vats',     name: 'The Brood Vats',         type: 'Amneo-vats',            owner: 'sumptown',             settlement: false,  income: 25, standing: 'Goliath hold it, so it pays 25 a cycle instead of the 15 it would pay anyone else', notes: 'Amneotic tanks in rows under the sump, lidded and bubbling. Sumptown grows its own, and the ones that come out wrong go back in.' },
  { id: 'rustfall-row',       name: 'Rustfall Row',           type: 'Mess Shack',            owner: 'precinct-22',          settlement: false,  income: 15, boon: 'Or recruit a Slopper at a 30 credit discount, if you have none', notes: 'Collapsed habs stacked nine deep with one kitchen still lit at the bottom. The queue forms before the shift horn and nobody skips it.' },
  { id: 'precinct-house-22',  name: 'Precinct House 22',      type: 'Settlement',            owner: 'precinct-22',          settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'Built to hold two hundred. Currently holds nineteen, a vox relay and a great deal of institutional stubbornness.' },
  { id: 'the-pit-market',     name: 'The Pit Market',         type: 'Mine Workings',         owner: 'precinct-22',          settlement: false,  income: 20, boon: 'Or take two respirators', notes: 'A worked-out pit the Enforcers reopened and now run themselves. The market that gave it its name trades on the spoil heap at the top.' },
  { id: 'coil-gardens',       name: 'The Coil Gardens',       type: 'Fence Hangout',         owner: null,                   settlement: false,  income: 15, boon: 'Or recruit a Dome Runner at a 30 credit discount, if you have none', notes: 'Pipework grown into a thicket, and a dozen quiet doors inside it. Whatever leaves the sector by the back way goes through here first.' },
  { id: 'reclaimers-breach',  name: "Reclaimers' Breach",     type: 'Settlement',            owner: 'archeo-3',             settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'Team 3 cut their way in here and named it for the work. The Tech-Acquisitor party staged out of this hold; their last transmission was a set of coordinates and nothing else.' },
  { id: 'generatorium',       name: 'The Generatorium',       type: 'Generatorium',          owner: 'archeo-3',             settlement: false,  income: 15, standing: '+1 Reputation', rep: 1, notes: 'Plasma conduits that have not gone cold in ten thousand years. Team 3 metered the output before they posted a single guard.' },
  { id: 'cog-market',         name: 'The Cog Market',         type: 'Tech Bazaar',           owner: 'sumptown',                   settlement: false,  income: 15, standing: 'An extra Trading Post roll every post-cycle, and the stalls are always open to the holder', notes: 'The up-hive draught comes down the old vent and keeps the stalls cool. Half the tech on the tables was still working when somebody pulled it out.' },
  { id: 'cinder-yard',        name: 'Cinder Yard',            type: 'Mine Workings',         owner: 'bjorn-prospectors',    settlement: false,  income: 20, boon: 'Or take two respirators', notes: 'Ash heaps that shift without warning. Three gangs are still down there somewhere.' },
  { id: 'grudgehold',         name: 'Grudgehold',             type: 'Settlement',            owner: 'bjorn-prospectors',    settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'Cut into the rock and ledgered to the last slate. Bjorn filed the claim first and has the paperwork to prove it.' },
  { id: 'holestead',          name: 'Holestead',              type: 'Settlement',            owner: 'resource-extraction',  settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'Company housing, company store, company arbitration. Resource Extraction filed second and disputes that it matters.' },
  { id: 'scrap-shoals',       name: 'The Scrap Shoals',       type: 'Mine Workings',         owner: 'resource-extraction',  settlement: false,  income: 20, boon: 'Or take two respirators', notes: 'Quarterly extraction targets are posted at the gate. Somebody has been correcting them in blood.' },
  { id: 'brass-stair',        name: 'The Brass Stair',        type: 'Bullet Den',            owner: 'resource-extraction',  settlement: false,  income: 15, boon: 'Or recruit an Ammo-Jack at a 30 credit discount, if you have none', notes: 'The steps go down into the sump and keep going. Somebody has been stacking crates on the dry landings for a very long time.' },
  { id: 'weeping-still',      name: 'The Weeping Still',      type: 'Synth Still',           owner: 'resource-extraction',  settlement: false,  income: 20, notes: 'Groundwater bleeds through the rockcrete in sheets and the condensers underneath catch every drop. What comes out the other end is sold as medicine. Sola Dosis filed on it off Quarantine\u2019s End and Resource Extraction LLC answered off the Brass Stair, one territory the other way; the company won and took it. A mining outfit now sells the Reach its medicine.' },
  { id: 'quarantines-end',    name: "Quarantine's End",       type: 'Settlement',            owner: 'chymist-cult',         settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'A cracked crystalflex dome, sealed off for something nobody will name and unsealed by the Chymists, who insist the air is clean now.' },
  { id: 'the-still-rows',     name: 'The Still Rows',         type: 'Rogue Las Factoria',    owner: 'chymist-cult',         settlement: false,  income: 20, boon: 'Escher only: instead of the income, add two lasguns to the stash for free', effect: 'Faulty Machinery: at the start of each end phase, randomly select a fighter from each gang. If that fighter is active, they become suppressed.', notes: 'Condensers in rows the length of a dome, half of them re-tooled to stamp power cells. Sola Dosis insists the fumes are therapeutic and the lasguns are legal.' },
  { id: 'black-ledger',       name: 'The Black Ledger',       type: 'Gambling Den',          owner: 'mycelium',                   settlement: false,  income: 15, standing: '+1 Reputation', rep: 1, notes: 'Debts here are recorded in a real book. People have died trying to edit it.' },
  { id: 'sunken-nave',        name: 'The Sunken Nave',        type: 'Settlement',            owner: 'mycelium',             settlement: true,   income: 15, boon: 'Or recruit a ganger at a 25 credit discount', notes: 'Cawdor built it, something else kept it. Mycelium Section took the crypts and left the nave to the candles.' },
  { id: 'ratgut-tunnels',    name: 'Ratgut Tunnels',         type: 'Bounty Den',            owner: 'mycelium',             settlement: false,  income: 25, notes: 'Not mapped, not mappable. Mycelium Section charges for guides and keeps a second ledger of who is worth money to somebody up-hive.' },
  { id: 'the-bonepipe',       name: 'The Bonepipe',           type: 'Rogue Doc Shop',        owner: 'chymist-cult',         settlement: false,  income: 15, boon: 'Or recruit a Rogue Doc at a 30 credit discount, if you have none', notes: 'The doc is good. The doc is also why several gangers answer to new names.' },
  { id: 'harvest-yard',       name: 'The Harvest Yard',       type: 'Corpse Farm',           owner: 'sumptown',             settlement: false,  income: 25, notes: 'Spools of cable taller than a Goliath, and the vats behind them. The yard takes what the Underhive has finished with and sends it up-hive as protein.' },
];

/* Twenty-two is structural: the ring below is laid out from this list, and
   the seed angles assume its length. How many of them are held is not —
   that moves every time a challenge is settled, so it is not asserted here. */
if (outer.length !== 22) throw new Error(`charted section is ${outer.length}, expected 22`);

const RAD = Math.PI / 180;

/* ---------- seeds ---------- */

const seeds = [];   // { kind: 'outer'|'inner', idx }

/* One layer. All twenty-two charted holdings sit on a single ring in the
   order they are listed, so a settlement keeps its second holding alongside
   it and the unclaimed ground falls between gangs rather than behind them.
   Angles are near-even and radii barely wander: the relaxation below is what
   decides the final shapes, and it is working towards equal area. */
/* Seeds sit on scaled copies of the sector wall, spaced by distance along
   that wall rather than by angle. A district with a long flat side is wider
   there than a circle would be, and spacing by angle would bunch tiles up
   against it; spacing by arc length keeps every tile the same width. */
function scaledWall(f, dx = 0, dy = 0) {
  return boundary.map((p) => [CX + dx + (p[0] - CX) * f, CY + dy + (p[1] - CY) * f]);
}

function spaceAlong(poly, n, startFrac) {
  const segs = poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    return { a, b, len: Math.hypot(b[0] - a[0], b[1] - a[1]) };
  });
  const total = segs.reduce((t, s) => t + s.len, 0);
  const pts = [];
  for (let k = 0; k < n; k++) {
    let d = ((startFrac + k / n) % 1) * total;
    for (const s of segs) {
      if (d <= s.len) {
        const t = s.len ? d / s.len : 0;
        pts.push([s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]);
        break;
      }
      d -= s.len;
    }
  }
  return pts;
}

const OUT_F = 0.795;                 // charted ring, as a fraction of the way to the wall
const INA_F = 0.50, INB_F = 0.21;    // the deep, outer and inner
const DEEP_DX = -12, DEEP_DY = 8;    // the deep sits a little off-centre
const INNER_COUNT = 18;   /* the deep, none of it claimed by anyone yet */
const RING_A = 12;

const jitPt = (p, amp) => [p[0] + jit(amp), p[1] + jit(amp)];

spaceAlong(scaledWall(OUT_F), outer.length, 0.30).forEach((p, i) => {
  seeds.push({ kind: 'outer', ring: 'ring', idx: i, meta: outer[i], f: OUT_F, p: jitPt(p, 16) });
});

const ringA = spaceAlong(scaledWall(INA_F, DEEP_DX, DEEP_DY), RING_A, 0.33);
const ringB = spaceAlong(scaledWall(INB_F, DEEP_DX, DEEP_DY), INNER_COUNT - RING_A, 0.12);

[...ringA, ...ringB].forEach((p, k) => {
  seeds.push({
    kind: 'inner', idx: k, f: k < RING_A ? INA_F : INB_F,
    designation: 'I-' + String(k + 1).padStart(2, '0'),
    p: jitPt(p, k < RING_A ? 15 : 12)
  });
});

/* ---------- power diagram, relaxed towards equal area ----------

   A plain Voronoi makes tiles whose size depends on how the seeds happened to
   land. Here each seed carries a weight, which slides its borders without
   moving the seed, and the weights are nudged every pass until every tile is
   close to its share of the sector. Shapes stay irregular; only the areas are
   levelled, and each tile gets its own target within a few per cent so the
   result is even rather than uniform. */

const RELAX_STEPS = Number(process.env.RELAX_STEPS ?? 90);
const AREA_SPREAD = Number(process.env.AREA_SPREAD ?? 0.09);   // per-tile target wobble
const LLOYD = Number(process.env.LLOYD ?? 0.3);                // how far a seed chases its centroid
const BAND_GIVE = Number(process.env.BAND_GIVE ?? 0.1);        // how far it may leave its band

function wallAt(angle, ox, oy) {
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let best = Infinity;
  for (let i = 0; i < boundary.length; i++) {
    const a = boundary[i], b = boundary[(i + 1) % boundary.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a[0] - ox) * ey - (a[1] - oy) * ex) / den;
    const u = ((a[0] - ox) * dy - (a[1] - oy) * dx) / den;
    if (t > 0 && u >= 0 && u <= 1) best = Math.min(best, t);
  }
  return best === Infinity ? 1 : best;
}                // how far a seed chases its centroid

function clipPower(poly, si, wi, sj, wj) {
  const nx = sj[0] - si[0], ny = sj[1] - si[1];
  const c = ((sj[0] * sj[0] + sj[1] * sj[1] - wj) - (si[0] * si[0] + si[1] * si[1] - wi)) / 2;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = a[0] * nx + a[1] * ny - c, db = b[0] * nx + b[1] * ny - c;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

const polyArea = (poly) => {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
};

function buildCells() {
  for (const s of seeds) {
    let cell = boundary.map((p) => [p[0], p[1]]);
    for (const o of seeds) {
      if (o === s) continue;
      cell = clipPower(cell, s.p, s.w, o.p, o.w);
      if (cell.length < 3) break;
    }
    s.raw = cell.length < 3 ? [] : cell;
  }
}

const sectorArea = polyArea(boundary);
for (const s of seeds) {
  s.w = 0;
  s.share = 1 + jit(AREA_SPREAD);
}
const shareSum = seeds.reduce((t, s) => t + s.share, 0);
for (const s of seeds) s.target = (sectorArea * s.share) / shareSum;

for (let step = 0; step < RELAX_STEPS; step++) {
  buildCells();
  const gain = 1.1 * (1 - step / (RELAX_STEPS * 1.6));
  for (const s of seeds) {
    const area = s.raw.length ? polyArea(s.raw) : 0;
    s.w += gain * (s.target - area);
    if (s.raw.length && LLOYD > 0) {
      const c = centroid(s.raw);
      let x = s.p[0] + (c[0] - s.p[0]) * LLOYD, y = s.p[1] + (c[1] - s.p[1]) * LLOYD;
      /* a seed may slide round its band but not wander out of it, or the
         charted ring stops being a ring */
      const ox = s.kind === 'inner' ? CX + DEEP_DX : CX;
      const oy = s.kind === 'inner' ? CY + DEEP_DY : CY;
      const a = Math.atan2(y - oy, x - ox);
      const wall = wallAt(a, ox, oy);
      const fr = Math.hypot(x - ox, y - oy) / wall;
      const lo = s.f * (1 - BAND_GIVE), hi = s.f * (1 + BAND_GIVE);
      const cl = Math.min(hi, Math.max(lo, fr));
      if (cl !== fr) { x = ox + Math.cos(a) * wall * cl; y = oy + Math.sin(a) * wall * cl; }
      s.p = [x, y];
    }
  }
  /* weights only matter relative to one another; keep them centred */
  const mean = seeds.reduce((t, s) => t + s.w, 0) / seeds.length;
  for (const s of seeds) s.w -= mean;
}

/* The Prospectors' Cut comes out on the corner Grudgehold and Holestead share,
   which is where both Ironhead companies want it. On the deep side of that
   corner there was one holding, not two, so the way in sat against I-06 rather
   than between anything.

   Sliding the I-06/I-07 border on its own would leave a T-junction where it
   used to end, and the deep's outline is walked from edges that have to match
   exactly, so I-07's seed moves instead: 88 units along the line towards the
   corner, which carries its border up to meet it. It happens after the
   relaxation, because the area pass would only pull the seed back.

   The figure is hand-found. Much less and I-07 stops short; much more and the
   corner itself starts to drift, taking the way in with it. */
const SEED_SLIDE = { 'I-07': [-47.08, -74.36] };
for (const s of seeds) {
  const d = s.designation && SEED_SLIDE[s.designation];
  if (d) s.p = [s.p[0] + d[0], s.p[1] + d[1]];
}

buildCells();
for (const s of seeds) {
  s.cell = dedupe(s.raw);
  if (s.cell.length < 3) throw new Error(`degenerate cell for ${s.designation ?? s.meta.id}`);
}

{
  const areas = seeds.map((s) => polyArea(s.cell));
  const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
  const dev = Math.sqrt(areas.reduce((t, a) => t + (a - mean) ** 2, 0) / areas.length) / mean;
  const lo = Math.min(...areas) / mean, hi = Math.max(...areas) / mean;
  console.log(`tiles    ${areas.length} cells, spread ${(dev * 100).toFixed(1)}% (smallest ${(lo * 100).toFixed(0)}%, largest ${(hi * 100).toFixed(0)}% of mean)`);
}

/* ---------- streets and tunnels ----------

   Blocks do not touch. Every cell is pulled back from its own edges, which
   turns the shared borders into a network of gaps — streets between blocks,
   and wider channels where a tunnel runs. A tunnel is a chain of those gaps
   picked by shortest path, so it threads between territories rather than
   cutting through them, and it gives a gang a way to the deep even when
   nothing it holds borders the entrance. */

const STREET = 6.5;   // ordinary gap between two blocks
const TUNNEL = 16;    // gap where a tunnel runs
/* An edge on the sector outline belongs to one block and nobody else, so it
   can be pushed outward without breaking a border. Each rim block reaches out
   its own distance, which gives the sector a ragged edge rather than the
   silhouette of the circle it was clipped to. */
const REACH_MIN = -22;
const REACH_VAR = 74;

/* planar graph of every cell edge */
const edgeUse = new Map();
for (const s of seeds) {
  for (let i = 0; i < s.cell.length; i++) {
    const a = s.cell[i], b = s.cell[(i + 1) % s.cell.length];
    const k = edgeKey(a, b);
    if (!edgeUse.has(k)) edgeUse.set(k, { a, b, cells: [] });
    edgeUse.get(k).cells.push(s);
  }
}

const ptOf = new Map();
for (const { a, b } of edgeUse.values()) { ptOf.set(ptKey(a), a); ptOf.set(ptKey(b), b); }

/* Tunnels may only follow gaps that touch the charted section: the deep is
   unsurveyed, so no route is known through its middle. */
const graph = new Map();
const DEEP_DETOUR = 4;   // how strongly a tunnel avoids skirting the deep
for (const [k, e] of edgeUse) {
  if (e.cells.length !== 2) continue;                     // not a gap between two blocks
  if (!e.cells.some((c) => c.kind === 'outer')) continue;
  const skirtsDeep = e.cells.some((c) => c.kind === 'inner');
  const w = Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1]) * (skirtsDeep ? DEEP_DETOUR : 1);
  for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) {
    const kp = ptKey(p);
    if (!graph.has(kp)) graph.set(kp, []);
    graph.get(kp).push({ to: ptKey(q), w, edge: k });
  }
}

function shortestPath(startKey, goalKey) {
  const dist = new Map([[startKey, 0]]);
  const prev = new Map();
  const done = new Set();
  for (;;) {
    let best = null, bestD = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < bestD) { bestD = d; best = k; }
    if (best === null) return null;
    if (best === goalKey) break;
    done.add(best);
    for (const arc of graph.get(best) ?? []) {
      const nd = bestD + arc.w;
      if (nd < (dist.get(arc.to) ?? Infinity)) {
        dist.set(arc.to, nd);
        prev.set(arc.to, { from: best, edge: arc.edge });
      }
    }
  }
  const edges = [], pts = [];
  let cur = goalKey;
  while (cur !== startKey) {
    const step = prev.get(cur);
    if (!step) return null;
    edges.push(step.edge);
    pts.push(ptOf.get(cur));
    cur = step.from;
  }
  pts.push(ptOf.get(startKey));
  return { edges, pts: pts.reverse(), length: dist.get(goalKey) };
}

/* vertices on the sector outline, and on the deep's border */
const rimVerts = new Set();
const deepVerts = new Set();
for (const e of edgeUse.values()) {
  if (e.cells.length === 1) { rimVerts.add(ptKey(e.a)); rimVerts.add(ptKey(e.b)); }
  else if (e.cells.some((c) => c.kind === 'inner') && e.cells.some((c) => c.kind === 'outer')) {
    deepVerts.add(ptKey(e.a)); deepVerts.add(ptKey(e.b));
  }
}

const seedOf = (id) => {
  const s = seeds.find((q) => q.kind === 'outer' && q.meta.id === id);
  if (!s) throw new Error(`unknown territory "${id}"`);
  return s;
};

function nearestVert(set, target) {
  let best = null, bestD = Infinity;
  for (const k of set) {
    const p = ptOf.get(k);
    const d = Math.hypot(p[0] - target[0], p[1] - target[1]);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
}

/* Each tunnel runs from a mouth out on the rim to a way into the deep on the
   far side, so the gangs nearest an entrance are not the only ones who can
   reach it. */
const TUNNEL_ROUTES = [
  { id: 'theta-run',    name: 'The Theta Run',  mouth: 'sumptown',       toward: ['reclaimers-breach'], gateway: 'theta-breach', breachAt: 'coil-gardens',
    notes: 'A maintenance bore running the width of the Reach, from the Sumptown wharves to Reclaimers’ Breach. It was cut to service the relay, and it runs on past the hole the Tech-Acquisitors made in its wall.' },
  { id: 'the-deadfall', name: 'The Deadfall',   mouth: 'quarantines-end', toward: ['grudgehold', 'holestead'], gateway: 'prospectors-cut',
    notes: 'A collapsed transit shaft walked end to end only twice. It comes out at the shaft both Ironhead companies have filed on.' }
];

/* A territory's tip: the corner of it that reaches furthest into the deep.
   A tunnel aims at one, and a gateway can be pinned to one the corridor only
   passes through, so extending a corridor does not drag its way in along. */
function deepTip(id, why) {
  const cellVerts = seedOf(id).cell.map(ptKey).filter((k) => deepVerts.has(k));
  if (!cellVerts.length) throw new Error(`"${why}": ${id} does not touch the deep`);
  let best = null, bestD = Infinity;
  for (const k of cellVerts) {
    const p = ptOf.get(k);
    const d = Math.hypot(p[0] - CX, p[1] - CY);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

const tunnels = TUNNEL_ROUTES.map((route) => {
  const mouthSeed = seedOf(route.mouth);
  const graphVerts = new Set(graph.keys());
  const outward = [
    mouthSeed.p[0] + (mouthSeed.p[0] - CX) * 0.35,
    mouthSeed.p[1] + (mouthSeed.p[1] - CY) * 0.35
  ];
  const startKey = nearestVert(graphVerts, outward);

  /* The far end sits on the deep's border. Where a way in was found from two
     territories at once, it comes out on the corner they share, so the mouth
     sits between them rather than off to one side of both. */
  const reachableDeep = new Set([...deepVerts].filter((k) => graph.has(k)));
  const pool = reachableDeep.size ? reachableDeep : deepVerts;
  let aim;
  if (route.toward.length > 1) {
    const sets = route.toward.map((id) => new Set(seedOf(id).cell.map(ptKey)));
    const shared = [...sets[0]].filter((k) => sets.every((set) => set.has(k)));
    const corner = shared.find((k) => deepVerts.has(k)) ?? shared[0];
    if (!corner) throw new Error(`"${route.id}": ${route.toward.join(" and ")} share no corner`);
    aim = ptOf.get(corner);
  } else {
    aim = deepTip(route.toward[0], route.id);
  }
  const goalKey = nearestVert(pool, aim);

  const path = shortestPath(startKey, goalKey);
  if (!path) throw new Error(`no route for tunnel "${route.id}"`);
  return { ...route, ...path, end: ptOf.get(goalKey), mouthPt: ptOf.get(startKey) };
});

const tunnelEdges = new Set();
for (const t of tunnels) for (const k of t.edges) tunnelEdges.add(k);

/* ---------- pull every block back from its edges ---------- */

function insetPolygon(poly, dists) {
  const n = poly.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sign = area > 0 ? 1 : -1;

  const lines = poly.map((a, i) => {
    const b = poly[(i + 1) % n];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * sign, ny = (dx / len) * sign;
    return { px: a[0] + nx * dists[i], py: a[1] + ny * dists[i], dx, dy };
  });

  const out = [];
  for (let i = 0; i < n; i++) {
    const l1 = lines[(i - 1 + n) % n], l2 = lines[i];
    const den = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(den) < 1e-9) { out.push([r2(l2.px), r2(l2.py)]); continue; }
    const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / den;
    let x = l1.px + l1.dx * t, y = l1.py + l1.dy * t;

    const v = poly[i];
    const cap = 2.2 * Math.max(Math.abs(dists[(i - 1 + n) % n]), Math.abs(dists[i]));
    const moved = Math.hypot(x - v[0], y - v[1]);
    if (moved > cap) {
      const f = cap / moved;
      x = v[0] + (x - v[0]) * f;
      y = v[1] + (y - v[1]) * f;
    }
    out.push([r2(x), r2(y)]);
  }
  return dedupe(out);
}

for (const s of seeds) {
  const reach = REACH_MIN + rnd() * REACH_VAR;   // this block's own extent
  const dists = s.cell.map((a, i) => {
    const b = s.cell[(i + 1) % s.cell.length];
    const k = edgeKey(a, b);
    if (tunnelEdges.has(k)) return TUNNEL;
    if (edgeUse.get(k).cells.length === 1) return -reach;
    return STREET;
  });
  s.block = insetPolygon(s.cell, dists);
  if (s.block.length < 3) throw new Error(`block collapsed for ${s.designation ?? s.meta.id}`);
  s.onTunnels = tunnels
    .filter((t) => s.cell.some((a, i) => t.edges.includes(edgeKey(a, s.cell[(i + 1) % s.cell.length]))))
    .map((t) => t.id);
}

/* ---------- union outline of the inner cells: edges used only once ---------- */

const innerSeeds = seeds.filter((s) => s.kind === 'inner');
const useCount = new Map();
const segments = new Map();
for (const s of innerSeeds) {
  for (let i = 0; i < s.cell.length; i++) {
    const a = s.cell[i], b = s.cell[(i + 1) % s.cell.length];
    const k = edgeKey(a, b);
    useCount.set(k, (useCount.get(k) ?? 0) + 1);
    if (!segments.has(k)) segments.set(k, [a, b]);
  }
}
const border = [...useCount.entries()].filter(([, n]) => n === 1).map(([k]) => segments.get(k));

/* chain the border segments into one closed loop */
const fromPoint = new Map();
for (const [a, b] of border) {
  if (!fromPoint.has(ptKey(a))) fromPoint.set(ptKey(a), []);
  if (!fromPoint.has(ptKey(b))) fromPoint.set(ptKey(b), []);
  fromPoint.get(ptKey(a)).push(b);
  fromPoint.get(ptKey(b)).push(a);
}
const innerPolygon = [];
{
  const start = border[0][0];
  let cur = start, prev = null;
  const guard = border.length + 4;
  for (let n = 0; n < guard; n++) {
    innerPolygon.push(cur);
    const opts = (fromPoint.get(ptKey(cur)) ?? []).filter((q) => !prev || ptKey(q) !== ptKey(prev));
    if (!opts.length) break;
    prev = cur;
    cur = opts[0];
    if (ptKey(cur) === ptKey(start)) break;
  }
}
if (innerPolygon.length !== border.length) {
  throw new Error(`inner outline did not close: walked ${innerPolygon.length} of ${border.length} edges`);
}

/* ---------- outer territories ---------- */

const innerEdgeKeys = new Set(border.map(([a, b]) => edgeKey(a, b)));
const outerSeeds = seeds.filter((s) => s.kind === 'outer');

/* Every cell is charted ground now, deep ones included, so adjacency runs
   across the whole sector rather than just the outer section. */
const cellId = (s) => (s.kind === 'outer' ? s.meta.id : s.designation.toLowerCase());

const edgeSets = new Map();
for (const s of seeds) {
  const keys = new Set();
  for (let i = 0; i < s.cell.length; i++) {
    keys.add(edgeKey(s.cell[i], s.cell[(i + 1) % s.cell.length]));
  }
  edgeSets.set(s, keys);
}

const adjacency = new Map(seeds.map((s) => [cellId(s), new Set()]));
for (const s of seeds) {
  const mine = edgeSets.get(s);
  for (const o of seeds) {
    if (o === s) continue;
    for (const k of edgeSets.get(o)) {
      if (mine.has(k)) { adjacency.get(cellId(s)).add(cellId(o)); break; }
    }
  }
}

const territories = outerSeeds.map((s) => {
  const t = s.meta;
  const bordersInner = s.cell.some((_, i) =>
    innerEdgeKeys.has(edgeKey(s.cell[i], s.cell[(i + 1) % s.cell.length])));
  const [lx, ly] = centroid(s.block);
  return {
    id: t.id,
    name: t.name,
    section: 'outer',
    ring: s.ring,
    type: t.type,
    settlement: t.settlement,
    owner: t.owner,
    income: t.income,
    boon: t.boon,
    standing: t.standing,
    rep: t.rep || null,
    effect: t.effect || BATTLEFIELD[t.type] || null,
    /* Set below, off the open challenges. Nobody marks this by hand. */
    contested: false,
    bordersInner,
    labelX: lx,
    labelY: ly,
    polygon: s.block,
    tunnels: s.onTunnels,
    links: [...adjacency.get(t.id)].sort(),
    notes: t.notes
  };
});

/* The deep is now divided into its sixteen holdings: the ground is drawn,
   but nothing is known about any of it. `surveyed` flips to true once a
   holding has a name and a type, not when it gains a shape. */
/* A holding stops being a blank the moment somebody walks it and lives.
   Walking it does not take it: the expedition comes back up with what it
   found and the ground goes on the map unclaimed, open to a challenge like
   any other. "owner" fills in when somebody holds it. Keyed by designation;
   everything not listed here is still a shape with nothing known about it. */
const WALKED = {
  'I-03': {
    name: 'The Writ Room',
    type: 'Bounty Den',
    owner: 'precinct-22',
    income: 25,
    notes: 'A room at the end of the Theta Run with the writs still nailed to the walls: bounties posted by somebody long gone, on people who are mostly dead, in hands nobody can read any more. Precinct 22 filed on it off their own Pit Market and Archeo-Acquisitions Team 3 came up out of Relumen to meet them. The Enforcers lost the room and left a man in it \u2014 and then took it in a settlement a cycle later, without a shot, when Team 3 conceded it in exchange for Relumen. The first ground in the deep Precinct 22 have held.'
  },

  'I-04': {
    name: 'Relumen',
    type: 'Generatorium',
    owner: 'archeo-3',
    income: 15,
    standing: '+1 Reputation',
    rep: 1,
    notes: 'A generatorium that had been dark long enough for the dust to settle in drifts. Archeo-Acquisitions Team 3 found the fault, cleared it, and the stack came back up on its own governors. It has been lit ever since. Team 3 held it against Mycelium Section in cycle one and took it outright in cycle two, when Precinct 22 conceded it as their half of a settlement over the Writ Room.'
  },

  'I-05': {
    name: 'The Rendering',
    type: 'Corpse Farm',
    owner: 'bjorn-prospectors',
    income: 25,
    notes: 'A corpse farm two walls in from the Blind Magazine, still running on whatever the Deadfall feeds it: racks, vats, and a nutrient line going somewhere nobody has followed yet. Sumptown Industries filed on it twice and lost it twice. In cycle one the Chymist Cult came down to meet them and the Escher held the floor and then walked out without claiming it. In cycle three the Goliaths called for it again and Bjorn “H.C.L.F”, who hold two of its six walls, came down and held it — and this time somebody wrote their name on it. The Prospectors own it: twenty-five a cycle, and their second cell of the deep after the Blind Magazine.'
  },

  'I-06': {
    name: 'The Blind Magazine',
    type: 'Bullet Den',
    owner: 'bjorn-prospectors',
    income: 15,
    boon: 'Or recruit an Ammo-Jack at a 30 credit discount, if you have none',
    notes: 'A munitions store at the bottom of the Deadfall, stacked and sealed and dark enough that the two Ironhead companies who walked into it from opposite ends shot at each other before either worked out who the other was. Resource Extraction LLC held the floor when the lamps came up, and gave it up a cycle later without a second shot being fired. Bjorn \u201cH.C.L.F\u201d hold it: the first cell of the deep anybody has ever owned.'
  },

  'I-08': {
    name: 'The Long Odds',
    type: 'Gambling Den',
    owner: 'mycelium',
    income: 15,
    standing: '+1 Reputation',
    rep: 1,
    notes: 'A gambling house at the bottom of the shaft between the Brass Stair and the Scrap Shoals: tables still set, chits still stacked, and a wheel that turns. Resource Extraction LLC filed on the tunnel and Mycelium Section went down to meet them. The Section held the floor and paid for it \u2014 four of the six came out on stretchers, and then walked out without claiming it. The company called for the room three weeks later and the Section came back and held it a second time. This time they wrote their name on it.'
  },

  'I-17': {
    name: 'The Last Round',
    type: 'Drinking Hole',
    owner: null,
    income: 15,
    boon: 'Or recruit a Hive Watcher at a 30 credit discount, if you have none',
    notes: 'The Chymist Cult filed on this one for the air and found a bar: a drinking hole one wall over from the Hollowbore, still stocked, still standing, and nobody behind the counter for a very long time. Mycelium Section held the room and left in a hurry. Nobody holds the ground.'
  },

  'I-02': {
    name: 'The Undercroft',
    type: 'Old Ruins',
    owner: null,
    income: 20,
    notes: 'A collapsed block under the Enforcers\u2019 own front step. Four of the six tunnels out of I-02 come up inside Precinct 22\u2019s block \u2014 the precinct house itself, the Writ Room, Rustfall Row and the Pit Market \u2014 which makes it the only charted cell in the deep that opens straight into a stronghold. The Enforcers filed their own call on it and Resource Extraction LLC came the length of the sector and held the floor. Nobody holds the ground.'
  },
  'I-13': {
    name: 'The Powder Room',
    type: 'Bullet Den',
    owner: null,
    income: 15,
    boon: 'Or recruit an Ammo-Jack at a 30 credit discount, if you have none',
    notes: 'The deepest cell anybody in the Reach has stood in, and what was in it was ammunition: racks of it, sorted and labelled, in a room that touches nothing on the surface at all. Mycelium Section walked it through the second rank of the deep and Sumptown Industries came down to meet them. The Section held the room and found the Witchseed in it. Nobody holds the ground.'
  },

  'I-15': {
    name: 'The Dust Quarter',
    type: 'Old Ruins',
    owner: null,
    income: 20,
    notes: 'A collapsed block of old habs between Relumen and the Writ Room, standing in its own rubble with the dust lying where it fell. Archeo-Acquisitions Team 3 filed on it and Sola Dosis came to meet them. The Van Saar held the ruins and came out of them with a vial of Psychofamile Pheromones and an Escher ganger in a sack. Nobody holds the ground.'
  },

  'I-16': {
    name: 'Five Ways Mess',
    type: 'Mess Shack',
    owner: null,
    income: 15,
    boon: 'Or recruit a Slopper at a 30 credit discount, if you have none',
    notes: 'Five charted tunnels meet at I-16 and what sits in the middle of them is a mess shack: long tables, a cold range, and stores that somebody has been keeping stocked. Bjorn H.C.L.F walked the hub and Precinct 22 came down the length of the sector after them. The Enforcers held the room. Nobody holds the ground.'
  },

  'I-18': {
    name: 'The Fallen Dome',
    type: 'Collapsed Dome',
    owner: null,
    income: 20,
    notes: 'A dome at the bottom of the second rank of the deep that came down on itself a long time ago and has been lying in its own pieces ever since. Sola Dosis filed on it and Bjorn \u201cH.C.L.F\u201d came down and held the floor, and what the Squats found under the fallen panelling was the Obscuroptikon. Nobody holds the ground.'
  },
  'I-14': {
    name: 'The Lower Yard',
    type: 'Corpse Farm',
    owner: null,
    income: 25,
    notes: 'Racks, vats and a nutrient line, two walls down from the Harvest Yard and running on the same principle. I-12 opens off the Harvest Yard and I-14 opens off I-12, so Sumptown Industries walked down two flights from their own corpse farm into a second one and did not come back up holding it: Archeo-Acquisitions Team 3 were waiting and took the floor without losing a fighter. It is the second corpse farm in the deep after the Rendering, which Sumptown also filed on and also lost. Nobody holds the ground.'
  },

  'I-07': {
    name: 'Hollowbore',
    type: 'Mine Workings',
    owner: 'resource-extraction',
    income: 20,
    boon: 'Or take two respirators',
    notes: 'A worked seam the Squats never filed, running back further than the lamps reach. Mycelium Section charted it and came back up with the air filters off the dead. Resource Extraction LLC called for it in cycle two and Bjorn H.C.L.F, who had lost the race to it by a day, declined to come down and argue. The seam is the company\u2019s first ground in the deep.'
  }
};

for (const s of innerSeeds) {
  const id = s.designation.toLowerCase();
  const found = WALKED[s.designation] || null;
  const [lx, ly] = centroid(s.block);
  territories.push({
    id,
    name: found ? found.name : null,
    designation: s.designation,
    section: 'inner',
    surveyed: !!found,
    type: found ? found.type : null,
    owner: found ? found.owner : null,
    hidden: false,
    income: found ? found.income : null,
    boon: found ? found.boon || null : null,
    standing: found ? found.standing || null : null,
    rep: found ? found.rep || null : null,
    effect: found ? found.effect || BATTLEFIELD[found.type] || null : null,
    contested: false,
    labelX: lx,
    labelY: ly,
    polygon: s.block,
    tunnels: s.onTunnels,
    links: [...adjacency.get(id)].sort(),
    notes: found ? found.notes : null
  });
}

/* ---------- the two known ways in, placed on the inner border ---------- */

const deepCentre = centroid(innerPolygon);

function pointOnInnerBorderAt(angle) {
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let best = null, bestDot = -Infinity;
  for (const p of innerPolygon) {
    const vx = p[0] - deepCentre[0], vy = p[1] - deepCentre[1];
    const len = Math.hypot(vx, vy) || 1;
    const dot = (vx / len) * dx + (vy / len) * dy;
    if (dot > bestDot) { bestDot = dot; best = p; }
  }
  return best;
}

function bearingFrom(ids) {
  let sx = 0, sy = 0;
  for (const id of ids) {
    const q = seeds.find((z) => z.kind === "outer" && z.meta.id === id);
    if (!q) throw new Error(`gateway references unknown territory "${id}"`);
    sx += q.p[0] - deepCentre[0];
    sy += q.p[1] - deepCentre[1];
  }
  return Math.atan2(sy, sx);
}

const tunnelEnd = (gatewayId) => {
  const t = tunnels.find((x) => x.gateway === gatewayId);
  if (!t) return null;
  return t.breachAt ? deepTip(t.breachAt, t.id) : t.end;
};
const gw1 = tunnelEnd("theta-breach") ?? pointOnInnerBorderAt(bearingFrom(["reclaimers-breach"]));
const gw2 = tunnelEnd("prospectors-cut") ?? pointOnInnerBorderAt(bearingFrom(["grudgehold", "holestead"]));

const gateways = [
  {
    id: 'theta-breach',
    name: 'The Theta Breach',
    from: ['coil-gardens'],
    discoveredBy: 'archeo-3',
    contested: false,
    x: gw1[0], y: gw1[1],
    notes: "A Tech-Acquisitor party staged out of Reclaimers' Breach, cut through at the tip of the Coil Gardens and went in. Contact was lost on the second day. The coordinates were the last thing anyone sent up."
  },
  {
    id: 'prospectors-cut',
    name: "The Prospectors' Cut",
    from: ['grudgehold', 'holestead'],
    discoveredBy: 'bjorn-prospectors',
    contested: false,
    x: gw2[0], y: gw2[1],
    notes: 'Found by Ironhead prospectors. Two companies have filed property rights over the shaft, neither claim struck out.'
  }
];

/* ---------- gangs ---------- */

/* An alliance is written down once, on the gang's own roster, because
   that is where the credits and the delegation already live. The tile on
   the gangs page needs it before anybody opens a roster fold, so it is
   lifted onto the gang record here rather than typed out a second time:
   change the roster and the tile follows on the next run. */
function allianceOf(rosterPath) {
  try {
    const r = JSON.parse(readFileSync(rosterPath, 'utf8'));
    return r.alliance ? { name: r.alliance.name, value: r.alliance.value || 0 } : null;
  } catch (e) {
    return null;
  }
}

const gangs = [
  { id: 'sumptown',            name: 'Sumptown Industries',               short: 'Sumptown',      house: 'House Goliath',      color: '#e03131', player: 'C0dy', rating: 1595, roster: 'data/rosters/sumptown.json' },
  { id: 'chymist-cult',        name: "'Sola Dosis' Chymist Cult",         short: 'Sola Dosis',    house: 'House Escher',       color: '#9d7ad4', logo: 'assets/gangs/chymist-cult.webp', player: 'AmaraTheSilent', rating: 1945, roster: 'data/rosters/chymist-cult.json' },
  { id: 'archeo-3',            name: 'Archeo-Acquisitions Team 3',        short: 'Archeo-3',      house: 'House Van Saar',     color: '#35a9c0', player: 'Gawarges', rating: 2000, roster: 'data/rosters/archeo-3.json' },
  { id: 'mycelium',            name: 'Mycelium Section',                  short: 'Mycelium',      house: 'House Delaque',      color: '#c3bdb2', player: 'Anton', rating: 2080, logo: 'assets/gangs/mycelium.svg', roster: 'data/rosters/mycelium.json' },
  { id: 'precinct-22',         name: 'Precinct 22',                       short: 'Precinct 22',   house: 'Palanite Enforcers', color: '#e8c23a', rating: 1790, roster: 'data/rosters/precinct-22.json' },
  { id: 'bjorn-prospectors',   name: 'Bjorn "H.C.L.F" Prospectors Group', short: 'Bjorn H.C.L.F', house: 'Ironhead Squats',    color: '#e8822c', player: 'Maxgame107', rating: 1310, roster: 'data/rosters/bjorn-prospectors.json' },
  { id: 'resource-extraction', name: 'Resource Extraction LLC',           short: 'Resource Ext.', house: 'Ironhead Squats',    color: '#6f9c33', player: 'Almindor', rating: 1790, roster: 'data/rosters/resource-extraction.json' }
].map((g) => ({ rating: 1100, motto: '', ...g }));

/* What a gang owes every cycle before it spends anything.

   Income on a gang card is what the ground and the standing pay, and a
   gang serving a debt does not get to keep that. The payment is not a
   ledger line until it is made \u2014 the ledger is money that moved \u2014 so
   it lives here instead, with the cycles it runs between, and the card
   works out which of them are live. It stops paying itself off the
   moment the last cycle passes. */
const obligations = {
  'chymist-cult': [
    { id: 'clan-loan', what: 'Clan loan repayment', amount: 82, from: 3, to: 6,
      note: 'Two hundred and fifty borrowed from the Escher clan leaders in cycle two at twelve per cent a cycle, repaid level over four. Three hundred and twenty-eight all told. It is more than Sola Dosis draw off their own ground, and against eighty-five a cycle of income it leaves the Cult three credits.' }
  ]
};

/* Things in the deep that are not gangs. Each one carries its own
   roster file, kept by hand the way a gang roster is, and the pieces
   a gang can take off it, which are held out of the archeotech dice
   so they cannot be found any other way. */
const adversaries = [
  { id: 'rogue-battleclade', name: 'The Rogue Battleclade', short: 'Battleclade',
    roster: 'data/rosters/rogue-battleclade.json',
    prize: ['hagioscope', 'grav-cannon'],
    blurb: 'Five servitors off a clade that lost whoever was giving it orders and did not stop. Four of them are mindless and the fifth does the thinking for all of them \u2014 kill the auto-proxy and the rest are machines. Nobody in the Reach has fought it. The Hagioscope and the Grav Cannon come off it and cannot be found any other way.' }
];

/* ---------- emit ---------- */

const data = {
  campaign: {
    name: 'The Hollow Reach',
    sector: 'Sector 7-Gamma, Hive Primus',
    edition: 'N26',
    arbitrator: 'Anton',
    cycle: 3,
    lastUpdated: '2026-12-20',
    /* The phase a cycle falls in is worked out from this plan, so there is
       only ever one number to change when the campaign moves on. */
    phases: [
      { id: 'exploration', name: 'Exploration Phase', cycles: 3,
        blurb: 'Gangs push out from what they hold and find out what is actually down here.' },
      { id: 'downtime-1',  name: 'Downtime',          cycles: 1, kind: 'downtime',
        blurb: 'No challenges. Recovery, trade and hiring before the next push.' },
      { id: 'occupation',  name: 'Occupation Phase',  cycles: 3,
        blurb: 'Ground is claimed and held. Territory changes hands in earnest.' },
      { id: 'downtime-2',  name: 'Downtime',          cycles: 1, kind: 'downtime',
        blurb: 'No challenges. Recovery, trade and hiring before the last push.' },
      { id: 'takeover',    name: 'Takeover Phase',    cycles: 3,
        blurb: 'The last fight over who runs the Reach.' },
      { id: 'wrap-up',     name: 'Campaign Wrap-up',  cycles: 1, kind: 'finale',
        blurb: 'Final standings, the deep is tallied, and the Reach is called.' }
    ],
    notice: 'Cycle three closes the Exploration Phase. Thirteen of the eighteen deep holdings have been surveyed, five of those are held, and five are still dark — and all five now have an expedition filed on them, one each from five different gangs. By the end of this cycle there should be nothing left in the Reach that nobody has walked.'
  },
  map: {
    viewBox: (() => {
      const drawn = [...territories.filter((t) => t.polygon).flatMap((t) => t.polygon), ...boundary];
const xs = drawn.map((p) => p[0]), ys = drawn.map((p) => p[1]);
      const pad = 18;
      const minX = Math.floor(Math.min(...xs) - pad), minY = Math.floor(Math.min(...ys) - pad);
      const maxX = Math.ceil(Math.max(...xs) + pad), maxY = Math.ceil(Math.max(...ys) + pad);
      return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
    })(),
    boundary,
    inner: {
      label: 'Uncharted Deep',
      blurb: 'Sealed until a Tech-Acquisitor party cut their way in and stopped transmitting. Thirteen of the eighteen holdings inside have been surveyed across two cycles of pushing; the last five are still dark.',
      polygon: innerPolygon,
      labelX: deepCentre[0],
      labelY: deepCentre[1]
    }
  },
  gangs: gangs.map((g) => {
    const a = g.roster ? allianceOf(g.roster) : null;
    const o = obligations[g.id];
    return { ...g, ...(a ? { alliance: a } : {}), ...(o ? { obligations: o } : {}) };
  }),
  gateways,
  tunnels: tunnels.map((t) => ({
    id: t.id,
    name: t.name,
    width: TUNNEL * 2,
    mouth: t.mouth,
    gateway: t.gateway,
    path: t.pts,
    notes: t.notes
  })),
  territories,
  /* Every piece carries what it is worth in credits. The number is the
     arbitrator's, set against what the thing does rather than against
     any list, and it is what the piece adds to a gang's rating and what
     it fetches if it is ever traded. It is not money: holding a piece
     does not put a single credit in anybody's stash.

     What the deep still has in it. An expedition that wins comes back up
     with one of these, and "holder" names the gang that took it — null
     while it is still down there waiting to be found.

     The table is only what is left. It began as eleven pieces on 2d6,
     where the curve did the work and a 7 was a toaster, and it filled
     with holes as fast as gangs took things out of it: a piece kept its
     number after somebody carried it off, and a player rolling that
     number rolled again. Six of the eleven results were dead by the end
     of cycle two.

     So the arbitrator renumbered it. A piece comes off the table the day
     somebody takes it, what is left is numbered from one with no gaps,
     and the die is however many are left \u2014 three now, so a D3. Nobody
     rolls a dead number again, and the die shrinks as the deep empties.

     What that costs is the curve: every piece left is equally likely,
     so the Time Sink is no longer a once-a-campaign prize. Renumber
     again whenever one is found, and keep the remaining rolls
     contiguous from one \u2014 the validator insists on it.

     A weapon carries its profile; everything else carries its rule in
     plain words, because a curio that does nothing is still worth having
     if everyone wants one. */
  archeotech: [
    { id: 'voidshell-harness', name: 'The Voidshell Harness', kind: 'Wargear', holder: 'mycelium',
      bearer: 'Galerina', value: 150,
      effect: 'Once per battle, take a 2+ save against a single attack. This save takes priority over the core rules for saves.' },

    { id: 'time-sink', roll: 1, name: 'The Time Sink', kind: 'Wargear', holder: null, value: 90,
      effect: 'Any enemy fighter within Engagement range suffers \u22121 WS. Time runs slow around the bearer, and it is not pleasant to stand near.' },

    { id: 'conversion-eradicator', roll: 3, name: 'Conversion Eradicator', kind: 'Wargear', holder: null, value: 110,
      effect: 'Every ranged weapon carried by this fighter gains +1 Strength and +1 AP, and becomes unstable.' },

    /* Set aside by the arbitrator rather than left on the table: this
       and the Grav Cannon are what a gang takes off the Rogue
       Battleclade, and the dice cannot hand either of them out. */
    { id: 'hagioscope', name: 'Hagioscope', kind: 'Wargear', holder: null, value: 60,
      effect: 'Before the battle, nominate one enemy fighter to be scanned. Gain +1 to hit against that fighter until the end of the battle.' },

    { id: 'psychofamile-pheromones', name: 'Psychofamile Pheromones', kind: 'One-shot', holder: 'archeo-3', bearer: 'Krell "Crackles" Rache', value: 45,
      effect: 'Pheromone Burst (Single) \u2014 once per battle, target an enemy fighter within 3\". For one round they are treated as a friendly model. The bearer has to be close enough to be breathed on.' },

    /* Took the Servo-arc Claw's slot the cycle Team 3 carried that one out
       of the deep. A piece drops off the table when somebody holds it, and
       whatever is waiting moves up. */
    { id: 'obscuroptikon', name: 'The Obscuroptikon', kind: 'Wargear',
      foundBy: 'bjorn-prospectors', holder: 'bjorn-prospectors', value: 120,
      effect: 'Ranged attacks targeting the bearer suffer \u22121 to hit. The field shows a shooter a corridor that is not there, and a fighter who walked out of it an hour ago.' },

    { id: 'grav-cannon', name: 'Grav Cannon', kind: 'Weapon', holder: null, value: 145,
      profile: { range: '12"/24"', lethality: 3, traits: ['Heavy', 'Ammo(5+)', 'Blast(5")', 'Graviton Pulse'] } },

    { id: 'taser-goad', roll: 2, name: 'Taser Goad', kind: 'Weapon', holder: null, value: 55,
      profile: { range: 'E', str: 'S+1', lethality: 1, traits: ['Melee', 'Parry', 'Shock(5+)', 'Concussive(5+)'] } },

    { id: 'servo-arc-claw', name: 'Servo-arc Claw', kind: 'Weapon', holder: 'archeo-3',
      bearer: 'Krell "Crackles" Rache', value: 80,
      profile: { range: 'E', str: 'S+2', ap: '1', lethality: 2, traits: ['Unwieldy', 'Shock(5+)', 'Rending(5+)', 'Damage(2)'] } },

    { id: 'servo-chirurgic-claw', name: 'Servo-chirurgic Claw', kind: 'Weapon', holder: 'resource-extraction',
      bearer: 'Nate', value: 85,
      profile: { range: 'E', str: 'S', lethality: 1, traits: ['Unwieldy', 'Rending(6+)'] },
      effect: 'Blessed Augmetic Surgery (Double) \u2014 choose a friendly Seriously Injured fighter within 1". That fighter is no longer Seriously Injured and regains 1 lost Wound.' },

    { id: 'witchseed', name: 'The Witchseed', kind: 'Implant',
      foundBy: 'mycelium', holder: 'bjorn-prospectors', value: 140,
      effect: 'Fitted to one fighter, once, and never taken back out. That fighter gains the Wyrd keyword and one Wyrd power of the player\u2019s choice. Nothing is added to them. Something that was always in there is simply no longer shut.' },

    /* The only piece in the table that pays its holder a standing point
       of reputation, which is the whole of what it is for: it does not
       do anything, and being the gang that has one is the point. */
    { id: 'archaeotoaster', name: 'Archaeotoaster', kind: 'Curio',
      foundBy: 'resource-extraction', holder: 'resource-extraction', value: 125, rep: 1,
      effect: 'A genuine bread-toasting machine out of the Dark Age of Technology. It does nothing of any value, and everybody wants one. Gain +1 reputation.' }
  ],

  /* Every challenge called this cycle, in the order it was issued, which is
     also the order they resolve in. A settled one keeps its place here and
     points at its entry in the log.

     An expedition names no holding. The deep is unsurveyed and the campaign
     keeps it that way: the arbitrator knows which tile a gang is walking
     into, the other players do not, and the tab prints "into the deep". The
     designation is here because the data has to resolve to a real tile for
     the validator; the page never shows it. */
  /* Not a gang. It holds no ground, earns nothing, fields no roster of
     its own choosing and never appears in the standings \u2014 it is what
     is down there. A call answered by one of these carries its id in
     `adversary` where a gang would have gone in `defender`. */
  adversaries: adversaries,

  challenges: [
    { id: 'c1-escher-pipe',  cycle: 1, kind: 'challenge',  challenger: 'chymist-cult',      territory: 'the-bonepipe', defender: 'mycelium', status: 'settled', battle: 'b1-bonepipe' },
    { id: 'c1-bjorn-deep',   cycle: 1, kind: 'expedition', challenger: 'bjorn-prospectors', target: 'i-06',         defender: 'resource-extraction', status: 'settled', battle: 'b7-blind-magazine',
      notes: 'The two prospecting outfits hold ground that touches at Holestead, and the tunnel they both filed on runs under it. Resource Extraction LLC were already down there, with a survey crew and a prior claim they are happy to read aloud.' },
    { id: 'c1-sumptown-yard', cycle: 1, kind: 'challenge',  challenger: 'sumptown',          territory: 'harvest-yard', defender: 'chymist-cult', status: 'settled', battle: 'b2-harvest-yard' },
    { id: 'c1-archeo-deep',  cycle: 1, kind: 'expedition', challenger: 'archeo-3',          target: 'i-04',         defender: 'mycelium', status: 'settled', battle: 'b6-relumen' },
    { id: 'c1-precinct-deep', cycle: 1, kind: 'expedition', challenger: 'precinct-22',      target: 'i-03',         defender: 'archeo-3', status: 'settled', battle: 'b9-writ-room',
      notes: 'I-03 is one wall off the Pit Market, which is Precinct 22\u2019s own ground, and one wall off Relumen, which Archeo-Acquisitions Team 3 lit earlier in the cycle. Both gangs had a reason to be in the same tunnel and the campaign put them in it.' },
    { id: 'c1-mycelium-deep', cycle: 1, kind: 'expedition', challenger: 'mycelium',         target: 'i-07',         defender: 'bjorn-prospectors', status: 'settled', battle: 'b4-hollowbore' },
    { id: 'c1-chymist-deep', cycle: 1, kind: 'expedition', challenger: 'chymist-cult',     target: 'i-17',         defender: 'mycelium', status: 'settled', battle: 'b8-last-round',
      notes: 'The Chymist Cult filed on I-17 off the back of what came out of the Hollowbore: it sits one wall over from the workings Mycelium Section charted, and whatever is breathable down there is of professional interest. Mycelium Section charted that wall, so Mycelium Section are the ones going back down to meet them.' },
    { id: 'c1-resource-stair', cycle: 1, kind: 'challenge',  challenger: 'resource-extraction', territory: 'brass-stair', defender: 'chymist-cult', status: 'settled', battle: 'b3-brass-stair' },
    { id: 'c1-precinct-rustfall', cycle: 1, kind: 'challenge', challenger: 'precinct-22', territory: 'rustfall-row', defender: 'sumptown', status: 'settled', battle: 'b5-rustfall-row',
      notes: 'A second call from Precinct 22 this cycle, which is one more than the rules allow. Two concessions left half the Reach with nothing to do, so the arbitrator let it stand.' },
    { id: 'c1-sumptown-deep', cycle: 1, kind: 'expedition', challenger: 'sumptown', target: 'i-05', defender: 'chymist-cult', status: 'settled', battle: 'b10-rendering',
      notes: 'Sumptown filed on the deep the cycle they lost Rustfall Row to the Enforcers. Ground nobody holds costs nothing to call for, and Sumptown would rather walk a tunnel than knock on the same door twice. The Chymist Cult go down against them, which points the same two gangs at each other for the second time this cycle: the first was the Harvest Yard, and the Chymists stood down rather than hold the gate.' },

    /* Cycle two. */
    { id: 'c2-resource-deep', cycle: 2, kind: 'expedition', challenger: 'resource-extraction', target: 'i-08', defender: 'mycelium', status: 'settled', battle: 'b13-long-odds',
      notes: 'I-08 touches both the Brass Stair and the Scrap Shoals, so Resource Extraction LLC are walking into it off their own ground rather than through anybody else’s. The company that spent cycle one being paid to go underground has decided to go underground for itself. Mycelium Section go down against them, which is the first time these two have been in the same tunnel.' },
    { id: 'c2-mycelium-deep', cycle: 2, kind: 'expedition', challenger: 'mycelium', target: 'i-13', defender: 'sumptown', status: 'settled', battle: 'b19-powder-room',
      notes: 'The first call in this campaign that reaches past the first rank of the deep. I-13 touches nothing on the surface at all: the Section have to go through I-10 or I-11 off the Sunken Nave to get to it, and the only charted thing next door is the Last Round, which is where they lost three to the Chymist Cult. Sumptown Industries are the ones going down after them, and they do not have far to go: I-13 shares a wall with I-14, which is the Goliaths\u2019 own call this cycle, and another with I-12, which opens off the Harvest Yard. Two Sumptown crews in adjoining tunnels on the same night. The Goliaths and the Delaque have never been pointed at each other before.' },
    { id: 'c2-chymist-deep', cycle: 2, kind: 'expedition', challenger: 'chymist-cult', target: 'i-18', defender: 'bjorn-prospectors', status: 'settled', battle: 'b23-i-18',
      notes: 'Sola Dosis can reach I-18 two ways: through I-09 off Quarantine’s End and the Still Rows, or back through the Last Round, which they walked and won in cycle one. That makes all three of this cycle’s calls — I-08, I-13 and I-18 — the same cluster of tunnels around the Last Round, and the three gangs calling them may well hear each other down there. Bjorn H.C.L.F go down against the Cult, which is a long way from Grudgehold and reached the way the Prospectors reach anything down there \u2014 through the Last Round, which touches I-18 on one side and I-16, their own call, on the other. Two Bjorn crews either side of the same drinking hole. The Squats and the Escher have never met.' },
    { id: 'c2-archeo-deep', cycle: 2, kind: 'expedition', challenger: 'archeo-3', target: 'i-15', defender: 'chymist-cult', status: 'settled', battle: 'b18-dust-quarter',
      notes: 'I-15 is the one square of the deep that touches both tunnels Team 3 have already walked: Relumen, which they called and won, and the Writ Room, which they held when Precinct 22 came down after them. It also touches the Last Round, which puts every call this cycle \u2014 I-08, I-13, I-15 and I-18 \u2014 in the same ring of tunnels. Four gangs underground at once, and every one of them now has somebody waiting in the dark except Mycelium Section at I-13. Sola Dosis go down against Team 3, which puts the Cult in two tunnels this cycle: their own call at I-18 and this one, three walls over.' },
    { id: 'c2-bjorn-deep', cycle: 2, kind: 'expedition', challenger: 'bjorn-prospectors', target: 'i-16', defender: 'precinct-22', status: 'settled', battle: 'b14-mess-shack',
      notes: 'I-16 is the hub of the deep: five charted tunnels touch it \u2014 Relumen, the Rendering, the Blind Magazine, Hollowbore and the Last Round \u2014 and two of those are ones the Prospectors have already walked. They took the Blind Magazine shaft in cycle one and found the other Ironhead company coming the other way, and they were the ones holding Hollowbore when Mycelium Section came down it. Both ways in are therefore known ground and neither went their way. Precinct 22 are the ones going down after them, which is the longest reach the Enforcers have made: every square of the deep they touch is at the far end of the sector by their own holdings, and the hub is as deep in as anybody goes. Precinct 22 and the Prospectors have never met.' },
    { id: 'c2-precinct-deep', cycle: 2, kind: 'expedition', challenger: 'precinct-22', target: 'i-02', defender: 'resource-extraction', status: 'settled', battle: 'b22-undercroft',
      notes: 'I-02 is the one square of the deep that touches all three Enforcer holdings at once: Precinct House 22, Rustfall Row and the Pit Market all open onto it. Whatever is down there is under their own feet, which is a different kind of reason for going than anybody else has this cycle \u2014 every other call is in the ring of tunnels around the Last Round, and this one is at the far end of the sector. It also touches the Brood Vats, which are Sumptown\u2019s, and the Writ Room, where Team 3 turned the Enforcers back in cycle one. Resource Extraction LLC go down against them, which is the longest walk anybody makes this cycle: every piece of ground the company holds is at the opposite end of the Reach, and I-02 opens onto nothing but Enforcer holdings, the Brood Vats and the Writ Room. The company and the Enforcers have never met either.' },
    { id: 'c2-bjorn-magazine', cycle: 2, kind: 'challenge', challenger: 'bjorn-prospectors', territory: 'i-06', defender: 'resource-extraction', status: 'settled', battle: 'b12-blind-magazine',
      notes: 'The first challenge in this campaign for ground in the deep rather than on the surface. Nobody formally holds the Blind Magazine \u2014 no inner cell has an owner \u2014 but Resource Extraction LLC were the ones left standing in it when the lamps came up in cycle one, and they have been spending its Ammo-Jack discount since, so Bjorn are calling them for it. It is also Bjorn\u2019s second call this cycle, after the expedition to I-16 one wall over: the same shaft, approached twice.' },
    { id: 'c2-sumptown-deep', cycle: 2, kind: 'expedition', challenger: 'sumptown', target: 'i-14', defender: 'archeo-3', status: 'settled', battle: 'b25-lower-yard',
      notes: 'Sumptown come in last and walk into the middle of everybody. I-14 touches nothing on the surface, so the Goliaths have to go through I-01 off any of their three holdings or through I-12 off the Harvest Yard to reach it, and what is on the other side is I-13, I-15 and the Last Round \u2014 which is to say Mycelium Section, Team 3, the Cult and Precinct 22, all in the same ring of tunnels in the same cycle. Team 3 go down against them, which puts the Van Saar in two tunnels of their own and closes the board: every call this cycle now has somebody waiting in the dark for it.' },
    { id: 'c2-chymist-still', cycle: 2, kind: 'challenge', challenger: 'chymist-cult', territory: 'weeping-still', defender: 'resource-extraction', status: 'settled', battle: 'b20-weeping-still',
      notes: 'The first call of the cycle that is not underground. The Weeping Still is unheld ground and it is wedged between the two gangs calling for it: Quarantine\u2019s End on one side is the Cult\u2019s, the Brass Stair on the other is Resource Extraction\u2019s, and both of them want the condensers. Sola Dosis have the better claim on paper \u2014 they already hold two stills and what the Weeping Still sells is medicine \u2014 but the Ironheads are the ones who can walk a crew onto it without crossing anybody. It is also the Cult\u2019s second call this cycle, after the expedition down to I-18, and the fourth fight the company is in: their own call at I-08, their challenge for Hollowbore, the walk down after the Enforcers at I-02, and this. Nobody in the Reach is in more.' },
    { id: 'c2-sumptown-market', cycle: 2, kind: 'challenge', challenger: 'sumptown', territory: 'cog-market', defender: 'bjorn-prospectors', status: 'settled', battle: 'b21-cog-market',
      notes: 'The second time Sumptown Industries have filed on ground they do not touch, and they lost the first one. The Cog Market is unheld and it is nowhere near them \u2014 every holding the company has is at the far end of the sector by the Brood Vats, and the stalls are four territories west of that. What does touch the Cog Market is Bjorn\u2019s Cinder Yard, which opens straight onto it, so the Prospectors are the ones answering. Team 3 have two holdings on it as well, the Generatorium and Reclaimers\u2019 Breach, and are staying out of it. It puts Bjorn H.C.L.F in four fights this cycle and Sumptown in three.' },
    { id: 'c2-precinct-writ', cycle: 2, kind: 'challenge', challenger: 'precinct-22', territory: 'i-03', defender: 'archeo-3', status: 'settled', battle: 'b15-writ-room',
      notes: 'A reclamation force, sent under Lady Haera\u2019s personal orders, for the room Precinct 22 already lost once. They filed on the Writ Room off the back of the Pit Market in cycle one and Archeo-Acquisitions Team 3 came up out of Relumen and held it; four Van Saar stood on the objectives and the fifth, Skarper \u201cGofer\u201d Raleski, took a shield from Sergeant Heemeyer and became the first death of the campaign. The writs are still nailed to the walls and the Bounty Den is still the richest unheld thing in the deep at twenty-five a cycle. This is the first time the same two gangs have been called over the same ground twice. It also puts both of them in three fights, and three of the four other tunnels those two are in open straight onto the Writ Room: I-02 is the Enforcers\u2019 own call, I-14 and I-15 are where Team 3 are, and all three share a wall with it. Only I-16, where the Enforcers are going down after Bjorn, is away from the room, and that is the far side of the deep.' },
    { id: 'c2-mycelium-ledger', cycle: 2, kind: 'challenge', challenger: 'mycelium', territory: 'black-ledger', defender: 'chymist-cult', status: 'settled', battle: 'b11-black-ledger',
      notes: 'The same shape as the Weeping Still, one side of the sector over. The Black Ledger is unheld and it sits between the two gangs calling for it: the Sunken Nave on one side is Mycelium\u2019s, the Still Rows on the other are the Cult\u2019s, and it is the richest thing left unclaimed above ground \u2014 fifteen a cycle and a point of reputation with it, which is another ten. It also means the Cult have a call out on one flank and a call coming in on the other, both over unheld ground and both in the same cycle: they are reaching west off Quarantine\u2019s End for the Weeping Still while Mycelium Section reach east off the Sunken Nave for the Ledger behind them. That puts Sola Dosis in four fights. Delaque gangs are not usually the ones who announce themselves, and a gambling den where the debts are written down in a real book is exactly the kind of ground Mycelium would rather own than burn.' },
    { id: 'c2-resource-hollowbore', cycle: 2, kind: 'challenge', challenger: 'resource-extraction', territory: 'i-07', defender: 'bjorn-prospectors', status: 'settled', battle: 'b17-hollowbore',
      notes: 'Mine Workings, twenty a cycle or two respirators out of the stores, and a mining company calling for them. Hollowbore is a worked seam the Squats never filed; Mycelium Section charted it in cycle one, beating Bjorn to it by a day and leaving four Squats on the floor, and then walked out without claiming it. Resource Extraction LLC touch it from two sides \u2014 Holestead and the Scrap Shoals both open onto it \u2014 which is more of the ground around it than anybody else has. It is the second call for deep ground this cycle and the first since the Blind Magazine proved a cell down there can carry a name, which the company watched happen one wall over, having given that one up without a shot. Bjorn H.C.L.F answer for it, which makes this the third time the two Ironhead companies have been pointed at the same ground and the second in two cycles at the bottom of the same shaft. Bjorn lost the race to Hollowbore in cycle one by a day, they own the Blind Magazine one wall over because the company walked away from it last week, and Grudgehold opens onto the seam as well. Neither of them is going to call this a misunderstanding twice.' },

    { id: 'c2-archeo-relumen', cycle: 2, kind: 'challenge', challenger: 'archeo-3', territory: 'i-04',
      defender: 'precinct-22', status: 'settled', battle: 'b16-relumen',
      notes: 'Archeo-Acquisitions Team 3 filed on the generatorium they lit themselves. Relumen has been burning on its own governors since cycle one and nobody holds it, which is fifteen a cycle and a point of reputation sitting in a tunnel that opens straight onto Reclaimers\u2019 Breach, the Team\u2019s own ground. The call went in on Precinct 22, who have a call of their own out on Team 3 this cycle for the Writ Room \u2014 the room the Van Saar came up out of Relumen to take off them in cycle one, and the fight that cost Team 3 the first death of the campaign. So the two of them are filed against each other in both directions at once, each standing on ground the other wants. It is Team 3\u2019s fourth fight of the cycle and the Enforcers\u2019 fourth as well.' },

    /* Filed after the Weeping Still, and the first third call anybody
       in the Reach has made. */
    { id: 'c2-resource-odds', cycle: 2, kind: 'challenge', challenger: 'resource-extraction',
      territory: 'i-08', defender: 'mycelium', status: 'settled', battle: 'b24-long-odds',
      notes: 'The company filed on the gambling house they found and could not keep. Resource Extraction LLC walked the Deadfall down to I-08 in this same cycle, Mycelium Section were waiting at the bottom of it, and the Section held the floor \u2014 four of their six came out on stretchers doing it, Slippery Jack on a slab and Puffball with a hand that no longer answers, and the company left Norn down there in the same condition. What neither of them did was claim the place. It is still unheld, still fifteen a cycle, and still a point of reputation to whoever writes their name on it, which makes it the richest unclaimed thing in the deep after the Writ Room. What has changed since is the ground around it. Six tunnels open onto the Long Odds and the company now hold three: the Brass Stair above it, the Scrap Shoals beside it, and Hollowbore, which they took off Bjorn H.C.L.F one wall over three weeks ago. Mycelium Section hold nothing that touches it at all \u2014 the Black Ledger, the Sunken Nave and the Ratgut Tunnels are all the far side of the sector \u2014 and the whole of their claim is that they won the fight for the floor and then walked out of it. That is the Section\u2019s habit: they charted Hollowbore in cycle one, beat Bjorn to it by a day, left four Squats on the ground and claimed nothing, and the company are holding that seam now. It is also the third call Resource Extraction LLC have made this cycle, which nobody in the Reach has done: every other gang has had two and so had they \u2014 the expedition down to the Long Odds and the challenge for Hollowbore. It puts the company in six fights and Mycelium Section in four, and the company have just come off the Weeping Still with twenty-nine experience and the heaviest sheet anybody has turned in. Mycelium Section have fought three times this cycle and been carried off a floor in every one of them.' },

    /* Cycle three opens. The Exploration Phase has one cycle left, and
       the two calls below are filed against each other in both directions. */
    { id: 'c3-bjorn-deep', cycle: 3, kind: 'expedition', challenger: 'bjorn-prospectors',
      target: 'i-01', defender: 'chymist-cult', status: 'open',
      notes: 'The last dark square on Sumptown\u2019s doorstep, and the Ironheads are the ones walking into it. I-01 has seven walls and three of them are Sumptown Industries \u2014 the settlement itself, the Brood Vats and the Harvest Yard all open onto it \u2014 which makes it the single most thoroughly surrounded piece of ground in the Reach and the only unsurveyed cell any gang can reach off three of its own holdings. Sumptown have never gone down it. They went through it in cycle two to reach I-14 and kept walking. Bjorn H.C.L.F hold nothing within two walls of the place: the Cinder Yard and Grudgehold are the far side of the sector and the Blind Magazine is deeper still, so this is the longest reach the Prospectors have made and it ends underneath the Goliaths\u2019 floor. It is also one of the five cells still dark with one cycle of the Exploration Phase left. Sola Dosis come up to meet them, in a cell neither of them owns a wall of: I-01 belongs to Sumptown Industries three sides over and to Precinct 22 on the fourth, and the Cult\u2019s nearest ground is five walls off at Quarantine\u2019s End, which is the far side of the sector. Two gangs with no claim on the place, fighting for it under a third gang\u2019s floor. They have met once, over I-18 in cycle two, and the Prospectors took it. For Sola Dosis it is the second of two fights in a week in which they have three credits to spend.' },

    { id: 'c3-sumptown-rendering', cycle: 3, kind: 'challenge', challenger: 'sumptown',
      territory: 'i-05', defender: 'bjorn-prospectors', status: 'settled', battle: 'b26-rendering',
      notes: 'Sumptown go back for the corpse farm they filed on and did not take. They called it in cycle one off the Cog Market, the Chymist Cult came down to meet them, and the Escher held the floor and then walked out of it \u2014 Grub Knuckle put four of them on the ground doing it, which is still the heaviest sheet any Sumptown ganger has turned in. It has sat unheld ever since: twenty-five a cycle, the richest unclaimed thing in the deep after the Writ Room, and Paid in Kind on the floor, which pays ten credits for every model put out of action in it. The gang they are calling for it is the one with the better approach. Bjorn H.C.L.F hold two of its six walls \u2014 the Cinder Yard above it and the Blind Magazine beside it, which is deep ground of their own sharing a wall, and nobody else in the Reach has that. Sumptown hold one wall, the Cog Market, and the older claim. So the two companies are filed against each other in both directions in the same cycle, the way Team 3 and Precinct 22 were over Relumen and the Writ Room: the Prospectors walking into the cellar under Sumptown\u2019s own settlement while the Goliaths reach across the sector for ground the Prospectors can see from two sides. Neither of them holds a square of it yet.' },

    { id: 'c3-resource-last-round', cycle: 3, kind: 'challenge', challenger: 'resource-extraction',
      territory: 'i-17', defender: 'mycelium', status: 'open',
      notes: 'The third time Resource Extraction LLC have filed on Mycelium Section and the third in two cycles. The first two were both for the Long Odds \u2014 the company walked the Deadfall down to it in cycle two, the Section were waiting at the bottom and held the floor with four of their six carried out, and then the company called them for it again in the same cycle and lost that too. The Section hold it now. This time the ground is the bar next door. The Last Round is unheld, fifteen a cycle, and the only piece of the deep that sits directly between two gangs who each own a wall of it: Hollowbore on one side is the company\u2019s, the Long Odds on the other is the Section\u2019s, and five of its other walls are still nobody\u2019s. Mycelium held the room once already, against the Cult in cycle one, and walked out of it without writing their name on anything \u2014 which is the Section\u2019s habit and the reason the place is still on the table. What makes this one different from the two before it is written on the territory card. Bar Brawl: no ranged weapons in the first round. Mycelium Section fight with a meltagun, a grav gun and a heavy flamer, and for one round in that room none of them exist. Resource Extraction bring two power fists and the heaviest axe on the Ironhead list.' },

    { id: 'c3-chymist-deep', cycle: 3, kind: 'expedition', challenger: 'chymist-cult',
      target: 'i-09', defender: 'archeo-3', status: 'open',
      notes: 'Sola Dosis go down the hole under their own back door. I-09 has eight walls, which is more than any other square in the deep, and two of them are the Cult\u2019s own ground \u2014 Quarantine\u2019s End and the Still Rows both open onto it. It is the only dark cell in the Reach that any gang can reach off two of its own holdings without crossing anybody, and the Cult only hold three. The accord with Mycelium Section from cycle one said as much in advance: it opened every approach to I-09, I-10 and I-11 to both of them, and this is the first time either has used it. The timing is not an accident. The Cult owe their clan eighty-two a cycle against eighty-five of income, which leaves them three credits to their name until cycle six; ground that pays for itself is the only kind of purchase they can still make, and they hold no deep ground at all \u2014 they and Sumptown are the only two companies in the Reach who do not. Four of I-09\u2019s other walls are the two gangs who have taken the most off them: Mycelium Section hold the Black Ledger and the Long Odds, Resource Extraction LLC the Brass Stair and the Weeping Still, and the Cult have been called by one or the other in both cycles. Archeo-Acquisitions Team 3 answer it, and they have no business being there at all: not one of I-09\u2019s eight walls is theirs, the nearest Van Saar ground is Relumen four walls off, and every deep square Team 3 have touched so far \u2014 Relumen, the Dust Quarter, the Lower Yard \u2014 has been within two of their own door. This is the longest reach they have made. It is also the first time Team 3 and Sola Dosis have been pointed at each other in three cycles, which leaves the Cult facing the best record in the Reach, five wins from six, with three credits to their name. The passage accord with Mycelium Section that named I-09 in cycle one is untouched by it: the Section are not the ones coming down the shaft, and the Van Saar never signed anything.' },

    { id: 'c3-precinct-deep', cycle: 3, kind: 'expedition', challenger: 'precinct-22',
      target: 'i-11', adversary: 'rogue-battleclade', status: 'open',
      prize: 'The Hagioscope and the Grav Cannon come off the Battleclade, not out of the archeotech dice.',
      notes: 'Precinct 22 file on the far corner of the Reach. I-11 is the deepest of the five cells still dark and the one furthest from the gang walking into it: four walls from the Precinct House, three from the Writ Room, and the Enforcers hold nothing within two walls of it. Three of its six walls are owned and all three belong to the same two gangs \u2014 the Sunken Nave and the Ratgut Tunnels are Mycelium Section\u2019s, the Bonepipe is the Cult\u2019s \u2014 and those are the two who signed the passage accord in cycle one that named I-11 in writing, opening every approach to it to each other and to nobody else. Precinct 22 are not party to it and do not need to be: the Undercroft, I-01 and I-12 run from their own door to the cell without crossing a soul. What that route crosses instead is the other expedition filed this cycle. I-01 is where Bjorn H.C.L.F are going, the Enforcers own a wall of it themselves in the Writ Room, and the two forces are walking down the same corridor in opposite directions. The Enforcers have been into the deep once before and it went the way it goes for everybody: they took the Five Ways Mess off Bjorn H.C.L.F in cycle two, held the floor, and walked out without writing their name on it. I-16 is still unheld. So are I-10, I-11 and I-12, and the Exploration Phase has this cycle to run. What is down there has since answered for itself: the Rogue Battleclade has been sighted in I-11, and the Enforcers are the ones who have to go through it. Nobody in the Reach has fought the thing yet. The two pieces that come off it have been held out of the archeotech dice since the campaign opened and cannot be found any other way \u2014 the Hagioscope, which marks a fighter and makes them easier to hit all battle, and the Grav Cannon, the heaviest gun on the table at a hundred and forty-five. The gang walking into it is the one that has twice taken the richest room in the deep off somebody and is carrying the joint-heaviest rating in the Reach at seventeen hundred and ninety. It is also the expedition with the longest walk and no wall of its own to start from.' },

    { id: 'c3-mycelium-deep', cycle: 3, kind: 'expedition', challenger: 'mycelium',
      target: 'i-10', defender: 'precinct-22', status: 'open',
      notes: 'Mycelium Section open the floor under their own house. I-10 is the shortest reach any gang has made into the deep: one wall off the Sunken Nave, which is the Section\u2019s settlement, and the Black Ledger makes two of its six walls theirs. Nobody else owns a square of it. The accord with Sola Dosis named this cell in cycle one along with I-09 and I-11, and both halves of it are being walked this cycle by the two gangs who signed it. What the Section do with what they find is the open question. They have taken four floors in the deep and written their name on one: Hollowbore in cycle one, charted a day ahead of Bjorn H.C.L.F with four Squats left on the ground and given up without a claim; the Last Round the same cycle, still unheld and still the ground Resource Extraction LLC are calling them for this week; the Powder Room in cycle two, held and abandoned; and the Long Odds, which they kept. The Powder Room sits one wall from I-10 on the other side. Precinct 22 answer it, which is the first time the Enforcers and the Section have been put opposite each other in three cycles \u2014 the last pairing in the Reach with no history at all. It is also the second hole Precinct 22 go down this week, and they are doing it one wall from the Section\u2019s own front door while the Rogue Battleclade waits for them in I-11, two squares along the same chain.' },

    { id: 'c3-archeo-deep', cycle: 3, kind: 'expedition', challenger: 'archeo-3',
      target: 'i-12', defender: 'mycelium', status: 'open',
      notes: 'Archeo-Acquisitions Team 3 reach for the last dark square and own nothing that touches it. I-12\u2019s two held walls belong to other people \u2014 the Harvest Yard is Sumptown\u2019s, the Bonepipe is the Cult\u2019s \u2014 and the nearest Van Saar ground is Relumen, three walls off. The route goes through the Writ Room, which is Precinct 22\u2019s and the room those two have fought over in both cycles, Team 3 taking it in cycle one and losing it back in cycle two; and then through I-01, where Bjorn H.C.L.F are walking this same cycle. Team 3 have the best record in the Reach \u2014 five wins from six, the one loss being that rematch \u2014 and the same habit as everybody else: they took the Dust Quarter and the Lower Yard in cycle two, won both floors, and claimed neither. I-14 and I-15 are still unheld and both share a wall with I-12. Mycelium Section come down to meet them, which puts the two heaviest gangs in the Reach against each other: two thousand and eighty against two thousand, the top of the table and the second. They have met once, in Relumen in cycle one, and Team 3 won it and have held the generatorium ever since. It is the Section\u2019s third fight of the cycle \u2014 their own expedition into I-10, the Last Round coming at them from Resource Extraction LLC, and now this \u2014 and more than anybody else is carrying.' }
  ],

  /* The log. A challenge that nobody turned up for is still how ground
     changed hands, so it goes in here with the games.

     Every entry carries the cycle it happened in. The real-world date is
     kept because it is how the arbitrator finds a game again, but nothing
     on the site is ordered or labelled by it: campaign time is what the
     players think in, and the phase is worked out from the cycle. */
  /* Money that did not come out of a battle. A battle's own rewards are
     already written down on the battle, so they are not repeated here: the
     site adds the two together and that sum IS the stash. Nobody keeps a
     running total by hand, so nobody can forget to.

     amount is credits in, or negative for credits out. gear is the same
     idea in objects rather than money: a crate bought, traded away, or
     strapped onto a fighter is one line with a positive or negative qty.
     An entry carries money, gear, or both. "what" is the one line that
     will be read back in six weeks' time, so it says where the thing
     came from, not what it was for. */
  ledger: [
    { id: 'l1-sumptown-cache', cycle: 1, gang: 'sumptown', amount: 25,
      what: 'Starting cache — founded for 1075 of 1100' },

    /* The same twenty credits written down twice, because it left one
       stash and landed in another. */
    { id: 'l1-magazine-restitution-paid', cycle: 1, gang: 'resource-extraction', amount: -20,
      what: 'Restitution to Bjorn H.C.L.F (Blind Magazine)' },
    { id: 'l1-magazine-restitution-taken', cycle: 1, gang: 'bjorn-prospectors', amount: 20,
      what: 'Restitution from Resource Extraction LLC (Blind Magazine)' },

    { id: 'l1-bjorn-sven-doc', cycle: 1, gang: 'bjorn-prospectors', amount: -30,
      what: 'Doctor’s visit (Sven Silverhorn)' },
    { id: 'l1-bjorn-territory-work', cycle: 1, gang: 'bjorn-prospectors', amount: 30,
      what: 'Territory work — Kadri Cromson, Alaric Drenger at 15 each' },

    /* The cycle's income, collected. The Income figure on a gang is a
       rate worked out from the ground they hold and the standing they
       have; a gang banks it once a cycle and that is one of these. A
       gang that has not collected yet has no line. */
    /* The stronghold paid nothing: the company took its boon instead, and
       a discount is not money until somebody spends it. The other two
       holdings and the standing are the whole of the eighty. */
    { id: 'l1-income-sumptown', cycle: 1, gang: 'sumptown', amount: 80,
      what: 'Cycle one income — Brood Vats 30, Harvest Yard 30, reputation 20. Sumptown took its stronghold boon instead of the money' },
    { id: 'l1-sumptown-territory-work', cycle: 1, gang: 'sumptown', amount: 30,
      what: 'Territory work — Chain-tooth Dax, Runt-biter at 15 each' },
    { id: 'l1-sumptown-doc', cycle: 1, gang: 'sumptown', amount: -30,
      what: 'Doctor’s visit (Stubs Johnson)' },
    { id: 'l1-sumptown-wally', cycle: 1, gang: 'sumptown', amount: -20,
      what: 'Wally Sump-Sucker hired (Bruiser) — 45 less the 25 stronghold discount' },
    { id: 'l1-sumptown-wally-knife', cycle: 1, gang: 'sumptown', amount: -5,
      gear: [{ item: 'Fighting knife', qty: -1, value: 5 }],
      what: 'Fighting knife (Wally Sump-Sucker)' },
    { id: 'l1-sumptown-slughead', cycle: 1, gang: 'sumptown', amount: -45,
      what: 'SlugHead Krell hired (Bruiser), full price' },
    { id: 'l1-sumptown-slughead-shotgun', cycle: 1, gang: 'sumptown', amount: -35,
      gear: [{ item: 'Combat shotgun', value: 35, note: 'bought' },
             { item: 'Combat shotgun', qty: -1, value: 35, note: 'onto SlugHead Krell the same day' }],
      what: 'Combat shotgun (SlugHead Krell)' },
    { id: 'l1-sumptown-goggles', cycle: 1, gang: 'sumptown', amount: -70,
      gear: [{ item: 'Photo-goggles', qty: -2, value: 35 }],
      what: 'Photo-goggles x2 at 35 each (Drak, Chain-tooth Dax)' },
    { id: 'l1-sumptown-goggles-dunny', cycle: 1, gang: 'sumptown', amount: -35,
      gear: [{ item: 'Photo-goggles', qty: -1, value: 35 }],
      what: 'Photo-goggles (Dunny Smokestack)' },
    { id: 'l1-sumptown-dirtbike', cycle: 1, gang: 'sumptown', amount: -35,
      gear: [{ item: 'Dirtbike', value: 35, note: 'bought' },
             { item: 'Dirtbike', qty: -1, value: 35, note: 'under SlugHead Krell the same day' }],
      what: 'Dirtbike (SlugHead Krell)' },

    { id: 'l1-income-mycelium', cycle: 1, gang: 'mycelium', amount: 80,
      what: 'Cycle one income — Sunken Nave + Ratgut Tunnels 50, reputation 30' },
    /* Two of the three holdings were taken as their boon rather than
       their money, which is how the company got its respirators and
       its Ammo-Jack. Only Holestead paid in credits. */
    { id: 'l1-income-resource-extraction', cycle: 1, gang: 'resource-extraction', amount: 50,
      what: 'Cycle one income — Holestead 20 (15 card, 5 block), reputation 30. Scrap Shoals and Brass Stair taken as boons' },
    { id: 'l1-resource-territory-work', cycle: 1, gang: 'resource-extraction', amount: 45,
      what: 'Territory work — Helga, Daedra, Alric at 15 each' },
    { id: 'l1-resource-respirators', cycle: 1, gang: 'resource-extraction',
      gear: [{ item: 'Respirator', qty: 2, value: 15 }],
      what: 'Respirators x2 from the Scrap Shoals, taken over its 20 credits' },
    { id: 'l1-resource-respirators-out', cycle: 1, gang: 'resource-extraction',
      gear: [{ item: 'Respirator', qty: -2, value: 15 }],
      what: 'Respirators issued — Karl, Helga' },
    { id: 'l1-resource-jack', cycle: 1, gang: 'resource-extraction', amount: -85,
      what: 'Jack hired (Ammo-Jack) — 115 less the 30 Brass Stair discount' },
    { id: 'l1-resource-medicae', cycle: 1, gang: 'resource-extraction', amount: -20,
      gear: [{ item: 'Medicae kit', qty: -1, value: 20 }],
      what: 'Medicae kit (Nate)' },
    { id: 'l1-resource-stim', cycle: 1, gang: 'resource-extraction', amount: -25,
      gear: [{ item: 'Stimm-slug stash', qty: -1, value: 25 }],
      what: 'Stim-slug stash (Helga)' },

    { id: 'l1-resource-mesh', cycle: 1, gang: 'resource-extraction', amount: -40,
      gear: [{ item: 'Mesh armour', qty: -1, value: 40 }],
      what: 'Mesh armour (Helga)' },

    { id: 'l1-income-bjorn', cycle: 1, gang: 'bjorn-prospectors', amount: 55,
      what: 'Cycle one income — Grudgehold + Cinder Yard 45, reputation 10' },

    /* One hire, written down five times, because the Drill-Kyn and the
       things he carries are bought separately and the company paid for
       each of them. A hundred and thirty out of a hundred and thirty-five,
       which leaves Bjorn H.C.L.F five credits and a sniper. */
    { id: 'l1-bjorn-dorin', cycle: 1, gang: 'bjorn-prospectors', amount: -45,
      what: 'Dorin Fyrskyr hired (Drill-Kyn Specialist)' },
    { id: 'l1-bjorn-dorin-rifle', cycle: 1, gang: 'bjorn-prospectors', amount: -55,
      gear: [{ item: 'Long rifle', qty: -1, value: 55 }],
      what: 'Long rifle (Dorin Fyrskyr)' },
    { id: 'l1-bjorn-dorin-stub', cycle: 1, gang: 'bjorn-prospectors', amount: -15,
      gear: [{ item: 'Ironhead stub gun', qty: -1, value: 15 }],
      what: 'Ironhead stub gun (Dorin Fyrskyr)' },
    { id: 'l1-bjorn-dorin-infra', cycle: 1, gang: 'bjorn-prospectors', amount: -10,
      gear: [{ item: 'Infra-sight', qty: -1, value: 10 }],
      what: 'Infra-sight (Dorin Fyrskyr)' },
    { id: 'l1-bjorn-dorin-knife', cycle: 1, gang: 'bjorn-prospectors', amount: -5,
      gear: [{ item: 'Fighting knife', qty: -1, value: 5 }],
      what: 'Fighting knife (Dorin Fyrskyr)' },

    { id: 'l1-mycelium-reishi', cycle: 1, gang: 'mycelium', amount: -45,
      what: 'Reishi hired (Ghost), with Medicate' },

    { id: 'l1-mycelium-respirators-out', cycle: 1, gang: 'mycelium',
      gear: [{ item: 'Respirator', qty: -2, value: 15 }],
      what: 'Respirators issued — Slippery Jack, Reishi' },

    { id: 'l1-mycelium-power-sword', cycle: 1, gang: 'mycelium', amount: -40,
      gear: [{ item: 'Power sword', qty: -1, value: 40 }],
      what: 'Power sword (Fly Agaric) — both Trading Post slots for the cycle' },

    { id: 'l1-mycelium-claws', cycle: 1, gang: 'mycelium', amount: -65,
      gear: [{ item: 'Psychomantic claws', qty: -1, value: 65 }],
      what: 'Psychomantic claws (Death Cap)' },

    { id: 'l1-mycelium-heavy-flamer', cycle: 1, gang: 'mycelium', amount: -95,
      gear: [{ item: 'Heavy flamer', qty: -1, value: 95 }],
      what: 'Heavy flamer (Galerina). The web gun it replaces went to Reishi' },

    { id: 'l1-archeo-cache', cycle: 1, gang: 'archeo-3', amount: 5,
      what: 'Starting cache' },

    /* The Breach is a settlement, and a settlement pays either in
       credits or in the thing it can do. Archeo-3 took the hiring
       terms instead, which is where Gristel came from, so the
       cycle's income is 70 against a rate of 90. */
    { id: 'l1-income-archeo', cycle: 1, gang: 'archeo-3', amount: 70,
      what: 'Cycle one income — Generatorium 20 (15 card, 5 adjacency), reputation 50. Reclaimers’ Breach taken as hiring terms' },
    { id: 'l1-archeo-territory-work', cycle: 1, gang: 'archeo-3', amount: 60,
      what: 'Territory work — Skorgen, Krell, Olro, Kirsche at 15 each' },
    { id: 'l1-archeo-gristel', cycle: 1, gang: 'archeo-3', amount: -5,
      what: 'Gristel Kabel hired (Munitioneer) — 30 less the 25 Reclaimers’ Breach discount' },
    { id: 'l1-archeo-grav-cutter', cycle: 1, gang: 'archeo-3', amount: -45,
      gear: [{ item: 'Grav-cutter', qty: -1, value: 45 }],
      what: 'Grav-cutter (Krell). Servo-arc claw fitted from stash, no credits' },
    { id: 'l1-archeo-krum', cycle: 1, gang: 'archeo-3', amount: -120,
      what: 'Krum Worstel hired (Sniper), with long las, infra-sight and refract cloak' },
    { id: 'l1-archeo-yurgen', cycle: 1, gang: 'archeo-3', amount: -115,
      what: 'Yurgen Holstien hired (Gunner), with combi-flamer and man-catcher' },

    { id: 'l1-income-precinct', cycle: 1, gang: 'precinct-22', amount: 85,
      what: 'Cycle one income — Rustfall Row 20, Precinct House 22 20, Pit Market 25, reputation 20. All three five up, one unbroken run' },
    { id: 'l1-precinct-ironwood', cycle: 1, gang: 'precinct-22', amount: -90,
      what: 'Patrolman Sergeant Ironwood hired (Champion), with medkit. The Captain’s boltgun handed down, no credits' },
    { id: 'l1-precinct-combi', cycle: 1, gang: 'precinct-22', amount: -60,
      gear: [{ item: 'Combi-boltgun/grenade launcher', qty: -1, value: 60 }],
      what: 'Palanite combi-boltgun with grenade launcher (Precinct Captain Uriel)' },
    { id: 'l1-precinct-hand-flamer', cycle: 1, gang: 'precinct-22', amount: -45,
      gear: [{ item: 'Hand flamer', qty: -1, value: 45 }],
      what: 'Hand flamer (Azazel)' },
    { id: 'l1-precinct-shotgun', cycle: 1, gang: 'precinct-22', amount: -35,
      gear: [{ item: 'Combat shotgun', qty: -1, value: 35 }],
      what: 'Combat shotgun (daniel)' },
    { id: 'l1-precinct-autopistol', cycle: 1, gang: 'precinct-22', amount: -10,
      gear: [{ item: 'Autopistol', qty: -1, value: 10 }],
      what: 'Autopistol (Ironwood)' },

    { id: 'l1-precinct-territory-work', cycle: 1, gang: 'precinct-22', amount: 75,
      what: 'Territory work — Jones, Cave Johnson, Azazel, Jamie Burton, daniel at 15 each' },

    { id: 'l1-chymist-territory-work', cycle: 1, gang: 'chymist-cult', amount: 45,
      what: 'Territory work — Curie, Kizzmekia, Claire at 15 each' },

    /* Two of the three holdings paid in kind rather than in credits, so
       the cycle's income is 50 against a rate of 85. The rest of it is on
       the two lines below it. */
    { id: 'l1-income-chymist', cycle: 1, gang: 'chymist-cult', amount: 50,
      what: 'Cycle one income — Quarantine’s End 20 (15 card, 5 block), reputation 30. The Bonepipe and the Still Rows taken as boons' },
    { id: 'l1-chymist-lasguns', cycle: 1, gang: 'chymist-cult',
      gear: [{ item: 'Lasgun', qty: 2, value: 15 }],
      what: 'Lasguns x2 from the Still Rows, taken over its 20 credits' },
    { id: 'l1-chymist-bonepipe', cycle: 1, gang: 'chymist-cult', amount: -60,
      what: 'Dr. The Bonepipe hired (Rogue Doc) — 90 less the 30 Bonepipe discount' },
    { id: 'l1-chymist-paracelsis', cycle: 1, gang: 'chymist-cult', amount: -50,
      what: 'Paracelsis hired (Shivver)' },
    { id: 'l1-chymist-caterina', cycle: 1, gang: 'chymist-cult', amount: -35,
      what: 'Caterina hired (Apprentice Chem Wytch)' },
    { id: 'l1-chymist-throwing-knives', cycle: 1, gang: 'chymist-cult', amount: -50,
      gear: [{ item: 'Throwing knife', qty: 5, value: 10 }],
      what: 'Throwing knives x5 at 10 each' },
    { id: 'l1-chymist-stiletto', cycle: 1, gang: 'chymist-cult', amount: -25,
      gear: [{ item: 'Stiletto knife', qty: 1, value: 25 }],
      what: 'Stiletto knife' },

    /* All eight out again, which is the first time any gang in the Reach
       has emptied its lockup. */
    { id: 'l2-chymist-knives-out', cycle: 2, gang: 'chymist-cult',
      gear: [{ item: 'Throwing knife', qty: -5, value: 10 }],
      what: 'Throwing knives issued — Carmine, Jean, Marie, Curie, Caterina' },
    { id: 'l2-chymist-lasguns-out', cycle: 2, gang: 'chymist-cult',
      gear: [{ item: 'Lasgun', qty: -2, value: 15 }],
      what: 'Lasguns issued — Marie, Curie' },
    { id: 'l2-chymist-stiletto-out', cycle: 2, gang: 'chymist-cult',
      gear: [{ item: 'Stiletto knife', qty: -1, value: 25 }],
      what: 'Stiletto knife issued — Caterina' },

    { id: 'l2-chymist-knives-sold', cycle: 2, gang: 'chymist-cult', amount: 28,
      gear: [{ item: 'Throwing knife', qty: -3, value: 10, note: 'sold' },
             { item: 'Stiletto knife', qty: -1, value: 25, note: 'sold' }],
      what: 'Knives sold x4 — Carmine, Caterina x2, Marie',
      audit: 'Three throwing knives at ten fetch five apiece. The stiletto cost twenty-five and half of twenty-five is twelve and a half, which rounds up to thirteen: twenty-eight, not the twenty-seven and a half the player reckoned. Half credits do not exist, and an odd half rounds up, so the Cult are half a credit better off than their own sheet says.' },
    { id: 'l2-chymist-mesh-moved', cycle: 2, gang: 'chymist-cult',
      gear: [{ item: 'Mesh armour', qty: -1, value: 40, note: 'moved' }],
      what: 'Mesh armour moved — Carmine to Caterina. No credits changed hands; the forty travels with the plate' },
    { id: 'l2-chymist-shotguns', cycle: 2, gang: 'chymist-cult', amount: -100,
      gear: [{ item: 'Shotgun with solid, scatter and acid ammo', qty: -2, value: 50 }],
      what: 'Shotguns x2 at 50 each (Curie, Jean) — 35 for the gun, 15 for the acid ammo',
      audit: 'The shotgun is TP 0 and the acid ammo is on the House Escher list at plus fifteen, so neither costs the Cult a rarity slot. Scatter and solid are the generic post profiles and check out. The acid profile is the player’s own — four and eight inches, Strength 3, AP -1, Blaze (5+) and Rapid Fire (1) — and is not in any page we hold, so it wants checking against the book before it is fired in anger.' },
    { id: 'l2-chymist-power-sword', cycle: 2, gang: 'chymist-cult', amount: -40,
      what: 'Power sword (Caterina)' },
    { id: 'l2-chymist-refractors', cycle: 2, gang: 'chymist-cult', amount: -100,
      gear: [{ item: 'Refractor field', qty: -2, value: 50 }],
      what: 'Refractor fields x2 at 50 each (Caterina, Rosalyn)',
      audit: 'The player is right that a refractor field stacks: the card says it may be combined with other armour and field armour, so Caterina and Rosalyn each have mesh and a 5+ invulnerable on top. A natural 1 on the field burns it out for the rest of the battle.' },

    /* The price of the settlement itself, on top of what each half of it
       paid out. The Enforcers wanted the Writ Room more than Team 3
       wanted Relumen, and paid the difference. */
    { id: 'l2-precinct-settlement', cycle: 2, gang: 'precinct-22', amount: -40,
      what: 'Settlement to Archeo-Acquisitions Team 3 over the Writ Room and Relumen' },
    { id: 'l2-archeo-settlement', cycle: 2, gang: 'archeo-3', amount: 40,
      what: 'Settlement from Precinct 22 for conceding the Writ Room' },
    /* The first ransom in the Reach. Ten credits, one way. */
    { id: 'l2-chymist-ransom', cycle: 2, gang: 'chymist-cult', amount: -10,
      what: 'Ransom to Archeo-Acquisitions Team 3 for Marie' },
    { id: 'l2-archeo-ransom', cycle: 2, gang: 'archeo-3', amount: 10,
      what: 'Ransom from Sola Dosis for Marie' },
    /* Team 3's post-cycle, off the player's own sheet. Four hundred and
       ten banked and four hundred and ten spent, to the credit. */
    { id: 'l2-income-archeo', cycle: 2, gang: 'archeo-3', amount: 150,
      what: 'Cycle two income \u2014 Reclaimers\u2019 Breach, the Generatorium and Relumen at 20 each (15 card, 5 adjacency), reputation 90' },
    { id: 'l2-archeo-territory-work', cycle: 2, gang: 'archeo-3', amount: 45,
      what: 'Territory work \u2014 Olro, Krum, Kirsche at 15 each' },
    { id: 'l2-archeo-las-cannon', cycle: 2, gang: 'archeo-3', amount: -200,
      what: 'Las cannon bought (Krum), 4 TP',
      audit: 'Two hundred credits and four rarity, which is what the Trading Post Addenda in Most Wanted prints: 24\"/48\", Strength 10, AP -3, 3 Lethality, Ammo (5+), Damage (2), Heavy. It is a las weapon, so Las Experts takes it to AP -4 in Van Saar hands. The table marks it with an asterisk and the footnote is not in the text layer of that PDF \u2014 worth checking against the printed page before anybody fires it.' },
    { id: 'l2-archeo-combi', cycle: 2, gang: 'archeo-3', amount: -85,
      what: 'Combi-flamer/man-catcher bought (Yurgen)',
      audit: 'The second. Yurgen was hired in cycle one for 115, which is a Tek at 30 and a combi-flamer/man-catcher at 85, so this is a duplicate of the gun he already carries rather than a replacement for it.' },
    { id: 'l2-archeo-heugh', cycle: 2, gang: 'archeo-3', amount: -50,
      what: 'Heugh \u201cGoblin\u201d Maan hired (Agitator, hanger-on)',
      audit: 'Fifty credits, and the Agitator is out of Most Wanted rather than the Van Saar list \u2014 an unaffiliated hanger-on, which means no Van Saar gang rule reaches him, so Las Experts does not touch his laspistol. Agitate the Masses is the reason to have him: declared when the crews are chosen, D3 reputation on a win, a point given away and a point handed to the other side on a loss. He can work a territory the rest of the time, which is a hanger-on who pays for himself.' },
    { id: 'l2-archeo-grav-cutter', cycle: 2, gang: 'archeo-3', amount: -45,
      what: 'Grav-cutter bought (Skorgen)' },
    { id: 'l2-archeo-las-projector', cycle: 2, gang: 'archeo-3', amount: -20,
      what: 'Las-projector fitted to the las cannon (Krum)' },
    { id: 'l2-archeo-sub-carbine', cycle: 2, gang: 'archeo-3', amount: -10,
      what: 'Las sub-carbine bought (Yurgen)' },
    /* The toll, both halves of it. */
    { id: 'l2-mycelium-passage', cycle: 2, gang: 'mycelium', amount: -50,
      what: 'Right of passage to Sumptown Industries, to the end of Exploration' },
    { id: 'l2-sumptown-passage', cycle: 2, gang: 'sumptown', amount: 50,
      what: 'Right of passage from Mycelium Section' },
    { id: 'l2-income-sumptown', cycle: 2, gang: 'sumptown', amount: 100,
      what: 'Cycle two income \u2014 Brood Vats 30, Harvest Yard 30, Cog Market 10, reputation 30',
      audit: 'Sumptown takes its settlement boon instead of the fifteen Sumptown itself would pay, the same trade they made in cycle one, and spent it this time on the discount for Krang. The Brood Vats and the Harvest Yard are both within two steps of the wharves so both pay five over; the Cog Market has no connected run home and pays five under. Three reputation at ten a point.' },
    { id: 'l2-sumptown-territory-work', cycle: 2, gang: 'sumptown', amount: 60,
      what: 'Territory work \u2014 Dunny Smokestack, Runt-biter, Stubs Johnson, Wally Sump-Sucker at 15 each' },
    { id: 'l2-sumptown-doc', cycle: 2, gang: 'sumptown', amount: -30,
      what: 'Doctor\u2019s visit (Grub Knuckle), carried in by Drak' },
    { id: 'l2-sumptown-krang', cycle: 2, gang: 'sumptown', amount: -20,
      what: 'Krang the Iron Dome hired (Bruiser) \u2014 45 less the 25 settlement discount' },
    { id: 'l2-sumptown-mungo', cycle: 2, gang: 'sumptown', amount: -175,
      what: 'Mungo Meat-Fist hired (\u2019Zerker, Brute)',
      audit: 'The forty-five was the mutated fists and bone spurs, which is one of exactly two options the book offers a \u2019Zerker and the only one that costs forty-five. Two hundred and twenty all told, and the book will not let him carry anything else for the rest of his life.' },
    { id: 'l2-sumptown-mungo-weapon', cycle: 2, gang: 'sumptown', amount: -45,
      what: 'Weapon upgrade (Mungo Meat-Fist)' },
    { id: 'l2-sumptown-monosight', cycle: 2, gang: 'sumptown', amount: -20,
      what: 'Mono-sight off the Trading Post, on the Cog Market\u2019s tech bazaar terms',
      audit: 'Bought but not yet assigned to a fighter, so it is money off the stash and nothing on a sheet. It wants a bearer before it counts toward the rating.' },
    { id: 'l2-sumptown-wally-cleaver', cycle: 2, gang: 'sumptown', amount: -25,
      gear: [{ item: 'Cleaver', qty: -1, value: 25 }],
      what: 'Cleaver bought (Wally Sump-Sucker), fighting knife into the stash' },
    { id: 'l2-sumptown-knife-moved', cycle: 2, gang: 'sumptown',
      gear: [{ item: 'Fighting knife', qty: -1, value: 5, note: 'moved' }],
      what: 'Fighting knife moved \u2014 Wally Sump-Sucker to Grub Knuckle, by way of the stash' },
    { id: 'l2-sumptown-krang-knife', cycle: 2, gang: 'sumptown', amount: -5,
      gear: [{ item: 'Fighting knife', qty: -1, value: 5 }],
      what: 'Fighting knife bought (Krang the Iron Dome)',
      audit: 'These three lines close the thirty-credit gap exactly. The company read the post-cycle as two hundred and sixty spent against an opening hundred and thirty; this ledger had a hundred and sixty and thirty left over. Two hundred and ninety against a hundred and sixty is nought, which is where the player ends too. The gap was never a missing receipt \u2014 it was the cleaver and the two knives.' },
    /* Resource Extraction LLC, the last post-cycle of the cycle. */
    { id: 'l2-income-resource-extraction', cycle: 2, gang: 'resource-extraction', amount: 160,
      what: 'Cycle two income \u2014 90 off the ground and 70 for seven reputation',
      audit: 'The company hold five pieces of ground and four of them paid: the Scrap Shoals at twenty-five, Hollowbore at twenty-five, the Brass Stair at twenty and the Weeping Still at twenty. Holestead is the stronghold and would have paid twenty with it, and the company took its boon instead \u2014 a ganger at twenty-five credits off \u2014 which is why the ground reads ninety rather than a hundred and ten. The Weeping Still is the one holding that pays its bare number: three held steps out from Holestead and the infrastructure rule only reaches two. Seven reputation at ten a point is the other seventy, and that seven is the highest standing in the Reach.' },
    { id: 'l2-resource-doc-norn', cycle: 2, gang: 'resource-extraction', amount: -30,
      what: 'Doctor\u2019s visit (Norn), carried in by Daedra' },
    { id: 'l2-resource-doc-helga', cycle: 2, gang: 'resource-extraction', amount: -80,
      what: 'Doctor\u2019s visit (Helga) with the fifty-credit surcharge, carried in by Karl',
      audit: 'Thirty for the table and fifty to add one to the die. Helga rolled a three, which is the stabilised band and a lasting injury with it; the four it became is a clean recovery. The fifty bought the exo-rig out of the injury table outright. Norn went in for the bare thirty on a two, rolled a three off the fifties lines, and walks an inch slower for the rest of the campaign \u2014 which is the whole argument for the surcharge in one post-cycle.' },
    { id: 'l2-resource-nova', cycle: 2, gang: 'resource-extraction', amount: -190,
      gear: [{ item: 'Power fist', qty: -1, value: 105 }, { item: 'Storm welder', qty: -1, value: 60 }, { item: 'Infra-sight', qty: -1, value: 10 }],
      what: 'Nova hired (Exo-Kyn) at 15 after the Holestead discount, with a power fist, a storm welder and an infra-sight bought alongside her',
      audit: 'Forty credits of Prospect for fifteen, which is the boon Holestead paid instead of its twenty \u2014 so the ground income and the recruit are the same decision read twice. A hundred and seventy-five of kit on top. An Exo-Kyn may take Power Pack and Exo Weapons and nothing else, and both the power fist and the storm welder are in the Exo sections, so the restriction holds. The arbitrator has ruled that it restricts weapons and nothing else, so the infra-sight is hers for the ordinary ten. The exo-suit comes with the fighter. The kit went to Helga rather than to Nova: the Exo Master takes the power fist, the storm welder and the sight, and the recruit inherits the gem extractor and the Ironhead combat shotgun the Exo Master has been carrying for two cycles. Helga goes to three hundred and sixty and Nova stands up at a hundred and twenty, which is the same four hundred and eighty either way \u2014 gear carries its value with it and the company is no richer or poorer for choosing which arm it hangs on. What the choice buys is a power fist on a three-plus Weapon Skill instead of a five-plus.' },
    { id: 'l2-resource-karl-kit', cycle: 2, gang: 'resource-extraction', amount: -111,
      gear: [{ item: 'Ironhead heavy stubber', qty: -1, value: 80 }, { item: 'Two-handed chainaxe', qty: -1, value: 70 }, { item: 'Infra-sight', qty: -1, value: 10 }, { item: 'Ironhead boltgun', qty: 1, value: 65 }, { item: 'Axe', qty: 1, value: 15 }, { item: 'Photo-lumens', qty: 1, value: 15 }],
      what: 'Karl re-armed \u2014 heavy stubber, two-handed chainaxe and an infra-sight bought; boltgun, axe and photo-lumens sold',
      audit: 'A hundred and sixty out, forty-nine back. The three sales are half price rounding up, which is Anton\u2019s rule: the boltgun\u2019s sixty-five makes thirty-three and not thirty-two and a half, and the axe and the lumens make eight apiece off fifteen. The Charter Master goes from a boltgun and an axe to the longest gun in the company and the heaviest axe on the list, and gives up the lumens to do it \u2014 the infra-sight does the same job better and goes on the stubber, which is the only ranged weapon he has left.' },
    { id: 'l2-resource-daedra-sight', cycle: 2, gang: 'resource-extraction', amount: -2,
      gear: [{ item: 'Infra-sight', qty: -1, value: 10 }, { item: 'Photo-lumens', qty: 1, value: 15 }],
      what: 'Daedra trades her photo-lumens for an infra-sight',
      audit: 'Eight back for the lumens and ten out for the sight, so the whole transaction is two credits and five off the rating. It goes on the grenade launcher, which is the only thing she shoots with. Both Ironhead officers made the same swap in the same post-cycle.' },
    /* Sold on, not dug up: the first time a piece of archeotech in the
       Reach has changed hands for credits. A hundred and twenty against
       a hundred and forty of book value. */
    { id: 'l2-mycelium-witchseed', cycle: 2, gang: 'mycelium', amount: 120,
      what: 'The Witchseed sold to Bjorn H.C.L.F' },
    { id: 'l2-bjorn-witchseed', cycle: 2, gang: 'bjorn-prospectors', amount: -120,
      gear: [{ piece: 'witchseed' }],
      what: 'The Witchseed bought from Mycelium Section' },
    { id: 'l1-chymist-rosalyn', cycle: 1, gang: 'chymist-cult', amount: -60,
      what: 'Rosalyn raised as a Death-Maiden' },
    /* The first loan in the Reach. The same twenty credits written down
       twice, like the restitution and the passage money, except that
       these ones are owed back: the term is in the words, because a
       debt nobody has repaid yet is not a number in anybody\u2019s stash.
       When it comes back it goes in as its own pair. */
    { id: 'l2-mycelium-loan-out', cycle: 2, gang: 'mycelium', amount: -35,
      what: 'Lent to Sola Dosis, due back cycle three' },
    { id: 'l2-chymist-loan-in', cycle: 2, gang: 'chymist-cult', amount: 35,
      what: 'Borrowed from Mycelium Section, due back cycle three' },
    /* And settled inside the same cycle it was lent in. The Cult went to
       their own clan for real money, which made the thirty-five from a
       rival house a debt they no longer had a use for. Paid back early,
       flat, with nothing on top \u2014 the term was in the words and the
       words did not mention interest. */
    { id: 'l2-chymist-clan-loan', cycle: 2, gang: 'chymist-cult', amount: 250,
      what: 'Clan loan secured from the Escher clan leaders',
      audit: 'Two hundred and fifty at twelve per cent a cycle over four cycles, repaid level. The exact annuity is 82.31 a cycle and the clan rounded it to eighty-two: four payments of eighty-two, three hundred and twenty-eight all told, of which seventy-eight is interest. First payment falls due in cycle three and the last in cycle six, which is the first cycle of the Takeover Phase \u2014 Sola Dosis will still be paying for Pomander when the Reach is being decided. Each payment goes on the ledger as it is made; this line is the money arriving.' },
    { id: 'l2-chymist-loan-back', cycle: 2, gang: 'chymist-cult', amount: -35,
      what: 'Repaid to Mycelium Section, early and in full' },
    { id: 'l2-mycelium-loan-back', cycle: 2, gang: 'mycelium', amount: 35,
      what: 'Repaid by Sola Dosis, early and in full' },
    { id: 'l2-mycelium-infra-sights', cycle: 2, gang: 'mycelium', amount: -30,
      gear: [{ item: 'Infra-sight', qty: -3, value: 10 }],
      what: 'Infra-sights x3 at 10 each (Fly Agaric, Amanita, Galerina)',
      audit: 'Ten apiece at TP 0, so three of them cost the Section no rarity and no slot. Fitted to the meltagun, the grav gun and the heavy flamer: a sight is attached to one weapon, not to the fighter. Galerina gets the least of it \u2014 a heavy flamer is a Template weapon and will not reach for the extra nine inches of visibility the way the other two will, though it still lets her pick a target in the dark and shoot through smoke.' },
    { id: 'l2-mycelium-doctor', cycle: 2, gang: 'mycelium', amount: -30,
      what: 'Doctor’s visit (Slippery Jack)'},
    { id: 'l2-mycelium-territory-work', cycle: 2, gang: 'mycelium', amount: 15,
      what: 'Territory work — Death Cap at 15'},

    /* How a holding is priced, which is not on the territory card and
       is worked out from the map: count the hops from the gang's own
       stronghold, through their own ground and nobody else's. The
       stronghold and everything within two hops of it is worth five
       over the card. Further out than that and still connected, the
       card is the card. Ground with no path home at all is worth five
       under it: a holding nobody can walk to from the gang's own
       territory costs more to keep than it returns.

       The `income` on a territory is the card value and nothing else.
       What a gang actually collects is this sum, and it changes the
       day the map does, which is why it is written out per cycle here
       rather than stored anywhere. */
    { id: 'l2-income-mycelium', cycle: 2, gang: 'mycelium', amount: 180,
      what: 'Cycle two income — Sunken Nave 20, Black Ledger 20, Ratgut Tunnels 30 (all five up, one unbroken run), the Long Odds 10 (five down, no run home), reputation 100' },

    /* The post-cycle spend. Four hundred credits in the stash at the top
       of it, two at the bottom, and almost all of the difference is one
       gun and two people. Everything bought off House Delaque's own
       equipment list costs no rarity at all, which is why a meltagun —
       rarity 4 through the Trading Post and the hardest thing in the
       Reach to find — went into the Section's hands for nothing but
       money. One rarity was spent all cycle, on a shock baton. */
    { id: 'l2-mycelium-parasol', cycle: 2, gang: 'mycelium', amount: -135,
      what: 'Parasol hired (Phantom) — 100, plus 35 for the Master of Whispers option' },

    { id: 'l2-mycelium-meltagun', cycle: 2, gang: 'mycelium', amount: -140,
      gear: [{ item: 'Meltagun', qty: -1, value: 140 }],
      what: 'Meltagun (Fly Agaric), House Delaque list' },

    { id: 'l2-mycelium-skull-cap', cycle: 2, gang: 'mycelium', amount: -30,
      what: 'Skull Cap hired (Psy-Gheist)' },

    { id: 'l2-mycelium-harness', cycle: 2, gang: 'mycelium', amount: -35,
      gear: [{ item: 'Psychomancer’s harness', qty: -1, value: 35 }],
      what: 'Psychomancer’s harness (Skull Cap)' },

    { id: 'l2-mycelium-reishi-pistol', cycle: 2, gang: 'mycelium', amount: -35,
      gear: [{ item: 'Flechette pistol', qty: -1, value: 35 }],
      what: 'Flechette pistol (Reishi)' },

    { id: 'l2-mycelium-shock-baton', cycle: 2, gang: 'mycelium', amount: -20,
      gear: [{ item: 'Shock baton', qty: -1, value: 20 }],
      what: 'Shock baton (Slippery Jack), Trading Post — the only rarity spent this cycle' },

    { id: 'l2-mycelium-web-gauntlet', cycle: 2, gang: 'mycelium', amount: -10,
      gear: [{ item: 'Web gauntlet', qty: -1, value: 10 }],
      what: 'Web gauntlet (Fly Agaric)' },

    { id: 'l2-mycelium-knives', cycle: 2, gang: 'mycelium', amount: -15,
      gear: [{ item: 'Fighting knife', qty: -3, value: 5 }],
      what: 'Fighting knives x3 at 5 each — Galerina, Amanita, Death Cap' },

    { id: 'l2-mycelium-stub-guns-sold', cycle: 2, gang: 'mycelium', amount: 5,
      gear: [{ item: 'Stub gun', qty: -2, value: 5, note: 'sold' }],
      what: 'Stub guns x2 sold — half of 10',
      audit: 'Three were going out until the web gun went back to Reishi and left Death Cap holding a knife. The third stays in the gang and goes to her. Two at five is ten, half of which is five with nothing to round — the three would have fetched eight, so keeping one costs the Section three credits.' },

    { id: 'l2-mycelium-smoke-sold', cycle: 2, gang: 'mycelium', amount: 15,
      gear: [{ item: 'Smoke grenades', qty: -2, value: 15, note: 'sold' }],
      what: 'Smoke grenades x2 sold — Fly Agaric, Destroying Angel' },

    { id: 'l2-bjorn-stub-gun-sold', cycle: 2, gang: 'bjorn-prospectors', amount: 8,
      what: 'Ironhead stub gun sold (Dorin Fyrskyr) — half of 15, rounded up' },

    { id: 'l2-bjorn-bolt-pistol', cycle: 2, gang: 'bjorn-prospectors', amount: -55,
      what: 'Ironhead bolt pistol (Dorin Fyrskyr), replacing the stub gun',
      audit: 'Settled 2026-12-19 against the Ironhead Squats prospectors list. The Ironhead bolt pistol is 6\"/12\", Strength 4, AP -1, 2 Lethality, Ammo (3+), Light, Rapid Fire (1) and Reliable \u2014 the Reliable was missing. Checking the rest of the arsenal at the same time moved four more profiles: the hand flamer never had Rapid Fire, the grenade launcher reaches 12\" and not 24\", and Dauntless was on nobody.' },

    /* Precinct House 22's cycle two, filed after Mycelium's. Four
       holdings in one unbroken run of Palanite ground, so every one of
       them is five up on its card and none of them is cut off: twenty,
       twenty, twenty-five and thirty. Then five officers on the ground
       at fifteen a head, and the whole of it spent the same afternoon on
       an automaton and a dog. */
    { id: 'l2-income-precinct', cycle: 2, gang: 'precinct-22', amount: 135,
      what: 'Cycle two income — Rustfall Row 20, Precinct House 22 20, Pit Market 25, Writ Room 30, reputation 40. All four five up, one unbroken run' },

    { id: 'l2-precinct-territory-work', cycle: 2, gang: 'precinct-22', amount: 75,
      what: 'Territory work — Jamie Burton, Azazel, Daniel, Cave Johnson, Specialist Ian at 15 each' },

    { id: 'l2-precinct-sanctioner', cycle: 2, gang: 'precinct-22', amount: -260,
      what: 'Sanctioner Pattern Automata hired — 235 off the patrol list, 25 to swap the pacifier assault claw for a concussion cannon' },

    { id: 'l2-precinct-mastiff', cycle: 2, gang: 'precinct-22', amount: -75,
      what: 'Hardcase cyber-mastiff (Precinct Captain Uriel)' },

    /* Bjorn H.C.L.F's cycle two. Three holdings in one unbroken run, so
       every one of them is five up and none is cut off, and then the
       doctor took back half of what the ground paid. */
    { id: 'l2-income-bjorn', cycle: 2, gang: 'bjorn-prospectors', amount: 95,
      what: 'Cycle two income — Cinder Yard 25, Grudgehold 20, Bullet Den 20, reputation 30. All three five up, adjoining the stronghold' },

    { id: 'l2-bjorn-territory-work', cycle: 2, gang: 'bjorn-prospectors', amount: 75,
      what: 'Territory work — Bjorn Ironbeard, Vikram Azril, Dorin Fyrskyr, Alaric Drenger, Kadri Cromson at 15 each' },

    { id: 'l2-bjorn-okri-doc', cycle: 2, gang: 'bjorn-prospectors', amount: -30,
      what: 'Doctor’s visit (Okri Goldhands) — stabilised, not recovered' },

    /* 'Sola Dosis' Chymist Cult's cycle two. Every credit they had and
       thirty-five they did not went on one signature. */
    { id: 'l2-income-chymist', cycle: 2, gang: 'chymist-cult', amount: 85,
      what: 'Cycle two income — 55 off three holdings, reputation 30. Quarantine’s End (stronghold) and the Still Rows five up, the Bonepipe five down for no run home',
      audit: 'The player filed the Still Rows at 20, the bare card. It is one step from the stronghold over their own ground, so by the infrastructure rule it pays 25. Their own total of 260 is right and agrees with this line; it is the itemisation that is five light.' },

    { id: 'l2-chymist-territory-work', cycle: 2, gang: 'chymist-cult', amount: 30,
      what: 'Territory work — Jean, Claire at 15 each' },

    { id: 'l2-chymist-nautica', cycle: 2, gang: 'chymist-cult', amount: -260,
      what: 'Mercator Nautica tithe, forming the alliance — same price to break it. Counts toward the gang rating while it holds' },

    { id: 'l2-chymist-apprentice', cycle: 2, gang: 'chymist-cult', amount: -35,
      what: 'Pomander hired (Apprentice Chem Wytch)',
      audit: 'Settled. Her card rates her at 50 against a 35-credit body, and the 15 is the lasgun, which came off Curie rather than out of stash. Thirty-five is right and the stash is zero.' }
  ],

  /* What the Reach remembers a fighter for. Experience and takedowns
     come out of the battle records on their own; an honour is the part
     no column can hold — the thing that happened that the campaign will
     still be telling stories about. The arbitrator writes these by hand
     and they are the only hand-written part of the Heroes board.

       gang      whose roster the fighter is on
       fighter   the name on that roster, spelled the way the sheet does
       title     two or three words, the way it would be announced
       what      the line that says why, read back in six weeks
       cycle     when it happened
       battle    the game it came out of, if it came out of one */
  honours: [
    { id: 'h1-burton-evidence', gang: 'precinct-22', fighter: 'Jamie Burton',
      title: 'Planted the Evidence', cycle: 1, battle: 'b5-rustfall-row',
      what: 'One game into the service, and already walking onto Sumptown\u2019s own ground to leave a quantity of illicit substance where the Palanites could find it later. It is the reason Precinct 22 can come back legally, which is worth more to the precinct than anything anybody shot that day.' },

    { id: 'h1-bowling-ball-stand', gang: 'bjorn-prospectors', fighter: 'The Iron Bowling Ball',
      title: 'Last One Standing', cycle: 1, battle: 'b4-hollowbore',
      what: 'Four of the crew went down in the workings, the Charter Master among them, and the Exo-Driller was the only thing left upright at the end of it. Finished the side job anyway. The Prospectors lost the seam and came back up with the work done.' },

    { id: 'h1-spydr-angel', gang: 'archeo-3', fighter: 'Spydr 17',
      title: 'Felled the Angel', cycle: 1, battle: 'b6-relumen',
      what: 'Not just a champion. Destroying Angel, who walked out of the Hollowbore the same cycle having put three Squats down and taken nothing back, went out cold in the generatorium to an Arachni-Rig. Whoever is at the top of this board, somebody can reach them.' },

    { id: 'h1-angel-charge', gang: 'mycelium', fighter: 'Destroying Angel',
      title: 'Answered the Charge', cycle: 1, battle: 'b8-last-round',
      what: 'A Blade Maiden came across the floor of the drinking hole at the Delaque and got exactly one answer. Destroying Angel killed her on her own charge, with a single blow, and was standing in the same place when it was over. The Chymist Cult have not said which of the two Maidens it was.' },

    { id: 'h1-carmine-brink', gang: 'chymist-cult', fighter: 'Carmine',
      title: 'Unkillable', cycle: 1, battle: 'b8-last-round',
      what: 'The Chem Mother went down in the drinking hole and got back up. Went down again, and got back up again. It took a third time of asking to finish the job, and by then four of the crew were out of action and the expedition was lost. The Chymist Cult did not win this one. Their leader is the reason it was not quicker.' },

    { id: 'h1-rosalyn-raised', gang: 'chymist-cult', fighter: 'Rosalyn',
      title: 'Did Not Stay Dead', cycle: 1, battle: 'b8-last-round',
      what: 'Carried out of the Last Round with a critical injury and nobody reached a doc in time. The Cult spent the downtime and sixty credits putting her back on her feet anyway, and what stood up at the end of it was a Death Maiden. Everything in the Reach that has seen her since knows what she is. That is worth something nobody earned with a gun.' },

    { id: 'h2-death-cap-fire', gang: 'mycelium', fighter: 'Death Cap',
      title: 'Would Not Burn', cycle: 2, battle: 'b13-long-odds',
      what: 'Set alight twice on the floor of the Long Odds and seriously injured by it both times, and got up both times. Four of the six Delaque who went down that shaft were carried back out of it; the Psy-Gheist walked, with nothing lasting on the sheet and the burns to show anyone who asks. A gang that loses its leader to a critical injury and still holds the floor does it on the ones who will not go down.' },

    { id: 'h2-claire-exit', gang: 'chymist-cult', fighter: 'Claire',
      title: 'Explosive Exit', cycle: 2, battle: 'b20-weeping-still',
      what: 'Helga came across the condenser floor in the exo-rig and Claire stood where she was. The charge put the Gun Maiden down, and on the way down she set off whatever she was still carrying: the Exo Master came out of the blast seriously hurt, which is the only thing any Escher did to an Ironhead all night. Sola Dosis lost the Weeping Still and five of the seven who went to it were carried off — Carmine and Rosalyn each a point of toughness lighter for good, Jean marked, Paracelsis grievous. Claire got up with nothing lasting on her, which for the decision she made is a better outcome than she had any right to. Every other badge in the Reach was won by somebody who was winning.' },
    { id: 'h2-drak-angel', gang: 'sumptown', fighter: 'Drak',
      title: 'Felled the Angel', cycle: 2, battle: 'b19-powder-room',
      what: 'The same badge Spydr 17 wears for the generatorium, and the second time anybody in the Reach has managed it. The Destroying Angel is the highest-renown fighter in the campaign and she went at the Goliath leader on the floor of the Powder Room: Drak turned aside most of what she swung at him and then knocked her out cold. She came off that floor with Horrid Scars, so the Nacht-Ghul is Fearsome now, which is a thing Sumptown Industries did to her and which every gang in the Reach has to look at from here on. Ergot, the wyrm that fights off Death Cap, went down in the same room and came up hating Drak personally. Sumptown still lost the fight.' },

    { id: 'h2-nate-flamer', gang: 'resource-extraction', fighter: 'Nate',
      title: 'Three Turns, One Flamer', cycle: 2, battle: 'b13-long-odds',
      what: 'A Prospect on his first game, left on his own with a hand flamer, holding three of Mycelium Section off for three turns together. He went down doing it and came back up on rapid healing, and by the end of it he had seriously injured two of them and put two out of action: eight experience out of one fight, which was more than anybody else at the Long Odds managed and is still the most any Resource Extraction fighter on legs rather than tracks has taken off a game. The Section held the room. They did not get past him to do it.' },
    { id: 'h2-nate-dice', gang: 'resource-extraction', fighter: 'Nate',
      title: 'Six Dice and Up Again', cycle: 2, battle: 'b20-weeping-still',
      what: 'Sola Dosis put six injury dice on him at once on the condenser floor and he came off it with minor injuries and nothing else. The second badge the Prospect has taken in one cycle and the second for the same thing: that he will not go down and stay down. He held three of Mycelium Section off with a hand flamer at the Long Odds, went under and came back up, and has now been shot at harder than anybody in the campaign without once being carried off a floor. Sergeant Heemeyer finally managed it with choke gas under a collapsed hab two games later, which took a weapon that does not have to hit anything. Nobody has done it with a gun.' },
    { id: 'h2-heemeyer-gas', gang: 'precinct-22', fighter: 'Sergeant Marvin Heemeyer',
      title: 'Found What Worked', cycle: 2, battle: 'b22-undercroft',
      what: 'Nobody in the Reach had put Nate on the floor. He held three of Mycelium Section off on his own with a hand flamer for three turns at the Long Odds, went under and came back up, and took six injury dice at once on the condenser floor at the Weeping Still and walked off it with minor injuries. Sergeant Heemeyer put him out of action under a collapsed hab with choke gas out of the Subjugator launcher, which is a weapon that does not have to hit anybody to do it: the gas went on the launcher when he was sworn in and this is what it was for. It is the sergeant\u2019s first badge, which is late for the man who killed Skarper \u201cGofer\u201d Raleski at the Writ Room and caused the first death of the campaign. Precinct 22 lost the Undercroft anyway, on their own call, one flight of stairs under their own precinct house.' }
  ],

  /* End-of-cycle actions. Between games a gang spends its fighters on
     something: training, a trip to the trading post, a visit to a doc.
     They happen at the end of every cycle, so each entry says which one.

       id       unique, e<cycle>-<gang>-<fighter>
       cycle    the cycle it closed
       gang     whose fighter it was
       fighter  the name on that gang\u2019s sheet
       action   what they did, in the words the table uses
       xp       experience the action paid, if it paid any
       notes    anything worth reading back

     A level is spent by rolling on the advancement table, and a roll can
     pay for several different things. When the dice have been read and
     the player has not chosen yet, the roll goes down by itself as
     "Advancement roll: N" and the advance follows later as its own
     entry. Nothing is owed to the sheet until then.

     The experience counts towards what a fighter is worth and therefore
     towards their level, the same as a battle. It does NOT count towards
     renown on the Heroes board: renown is for what a fighter did to the
     other gangs, and everybody gets the same actions. A fighter stuck in
     recovery has no entry, because recovery is not something they did. */
  /* What gangs have agreed between themselves. Not a fight and not ground:
     a thing one gang lets another do, for a stated stretch of the campaign.
     `phase` is the phase it runs to the end of, which the site turns into a
     cycle, so the agreement expires on its own when the campaign moves on
     and nobody has to remember to delete it. */
  accords: [
    { id: 'a2-goliath-delaque-passage', kind: 'Passage', from: 2, phase: 'exploration',
      grantor: 'sumptown', grantee: 'mycelium',
      what: 'Mycelium Section may cross Sumptown ground unchallenged, for fifty credits',
      notes: 'The first agreement in the Reach that anybody has been paid for. Mycelium Section needed to reach I-13, which touches nothing on the surface at all, and the ways in run through ground Sumptown Industries hold; the Goliaths named a price and the Section paid it. Fifty credits, good to the end of the Exploration phase. It cost them the whole of what the Powder Room paid out and then some, and they walked into the deepest room anybody has stood in and came out of it with the Witchseed, so neither side is complaining. Sumptown then came down the same tunnel to fight them for it anyway, which the agreement does not forbid.' },

    { id: 'a1-escher-delaque-passage', kind: 'Passage', from: 1, phase: 'exploration',
      between: ['chymist-cult', 'mycelium'], mutual: true,
      what: 'Each may cross the other\u2019s ground unchallenged',
      notes: 'Agreed between Sola Dosis and Mycelium Section at the start of the Exploration phase, before either had walked the deep. It opens the whole eastern side of the Reach to both of them: Quarantine\u2019s End, the Still Rows and the Bonepipe on the Cult\u2019s side, the Sunken Nave, the Ratgut Tunnels and the Black Ledger on the Section\u2019s, and between them every approach to I-09, I-10 and I-11 without either crossing anybody else.' },

    { id: 'a1-escher-delaque-claims', kind: 'Claims', from: 1, phase: 'exploration',
      between: ['chymist-cult', 'mycelium'], mutual: true,
      what: 'The Bonepipe for the Black Ledger \u2014 neither contests the other\u2019s',
      notes: 'The other half of the same arrangement, and the reason two challenges went the way they did. Mycelium Section did not come to the Bonepipe in cycle one and the Rogue Doc went to the Cult unopposed; Sola Dosis did not come to the Black Ledger in cycle two and the Gambling Den went to the Section the same way. Both parties maintain that the fight at the Last Round, in which four Escher went down and Mycelium Section lost nobody, was an unfortunate accident.' }
  ],

  /* Who is not coming back. A dead fighter leaves the roster, because a
     roster is who a gang can field, but the log keeps naming them: the
     battle they died in, the downtime that killed them. This is the list
     that says a name off the sheet is dead rather than mistyped. */
  fallen: [
    { gang: 'archeo-3', fighter: 'Skarper "Gofer" Raleski', archetype: 'Subtek', cycle: 1,
      battle: 'b9-writ-room',
      what: 'Took a shield from Sergeant Marvin Heemeyer in the Writ Room. The first death of the campaign, and sixty credits off the Van Saar rating.' },
    { gang: 'sumptown', fighter: 'Billy-fo-finger', cycle: 1,
      what: 'Carried off the stacks at Rustfall Row and never seen by a doctor. Sumptown had one doctor\u2019s fee that cycle and spent it on Stubs Johnson. The second death of the campaign and the first nobody caused.' },
    { gang: 'sumptown', fighter: 'SlugHead Krell', archetype: 'Bruiser', cycle: 2,
      battle: 'b19-powder-room',
      what: 'Signed on at full price in the cycle-one downtime, fought one game, and did not come off the floor of it. Fly Agaric put him out of action in the Powder Room; he tried to get clear, rolled a one, then rolled sixty-six on what followed, and the lead slug in his head went off where he stood. The third death of the campaign and the first Mycelium Section have caused. A hundred and twenty credits off the Goliath rating, and his cleaver, his combat shotgun and the only bike Sumptown owned went back into the lockup.' }
  ],

  endOfCycle: [
    { id: 'e1-mycelium-death-cap', cycle: 1, gang: 'mycelium', fighter: 'Death Cap',
      action: 'Training', xp: 2,
      notes: 'Two points, and the only fighter in the Reach for whom two points were worth a level.' },
    { id: 'e1-mycelium-death-cap-advance', cycle: 1, gang: 'mycelium', fighter: 'Death Cap',
      action: 'Advance: Willpower +1',
      notes: 'The level the training bought, spent on nerve. Willpower 7 to 8, and five credits on the rating.' },
    { id: 'e1-mycelium-wyrm', cycle: 1, gang: 'mycelium', fighter: 'Ergot',
      action: 'Training', xp: 2,
      notes: 'Training is the only end-of-cycle action a beast can take. It took it.' },
    { id: 'e1-mycelium-destroying-angel', cycle: 1, gang: 'mycelium', fighter: 'Destroying Angel',
      action: 'Trading post',
      notes: 'One of the Section\u2019s two slots at the post. Both of them went on the same thing: a power sword, which went to Fly Agaric rather than to the Nacht-Ghul who fetched it.' },
    { id: 'e1-mycelium-destroying-angel-advance', cycle: 1, gang: 'mycelium', fighter: 'Destroying Angel',
      action: 'Advance: Initiative +1',
      notes: 'Fifteen experience out of three games took the Nacht-Ghul from level ten to level eleven, and what came back off the roll was speed. Initiative 5 to 6.' },
    { id: 'e1-mycelium-fly-agaric', cycle: 1, gang: 'mycelium', fighter: 'Fly Agaric',
      action: 'Trading post',
      notes: 'The other slot, and the Phantom came back up with a power sword on the belt. Forty credits, and forty onto the rating.' },
    { id: 'e1-mycelium-puffball', cycle: 1, gang: 'mycelium', fighter: 'Puffball',
      action: 'Training', xp: 2 },
    { id: 'e1-mycelium-amanita', cycle: 1, gang: 'mycelium', fighter: 'Amanita',
      action: 'Training', xp: 2 },
    { id: 'e1-mycelium-amanita-advance-1', cycle: 1, gang: 'mycelium', fighter: 'Amanita',
      action: 'Advance: Ballistic Skill +1',
      notes: 'Two levels in one cycle, which nobody else in the Reach managed. This is the first of them: 5+ to 4+.' },
    { id: 'e1-mycelium-amanita-advance-2', cycle: 1, gang: 'mycelium', fighter: 'Amanita',
      action: 'Advance: Infiltrate',
      notes: 'And the second. A Shadow who came up from one experience to nine in a single cycle now starts the game somewhere nobody put her.' },
    { id: 'e1-mycelium-galerina', cycle: 1, gang: 'mycelium', fighter: 'Galerina',
      action: 'Training', xp: 2,
      notes: 'Five of the six Delaque who could train did. All but one of them finished the cycle a single point short of a level.' },
    { id: 'e1-mycelium-galerina-advance', cycle: 1, gang: 'mycelium', fighter: 'Galerina',
      action: 'Advance: Overwatch',
      notes: 'Three games of turning up and watching, and the Shadow came back up with the first skill on the sheet. Ten credits on the rating.' },

    { id: 'e1-sumptown-drak', cycle: 1, gang: 'sumptown', fighter: 'Drak',
      action: 'Medical escort: Stubs Johnson',
      notes: 'The Forge Tyrant went down on his own ground at Rustfall Row and spent the cycle getting over it. What he did with the downtime was walk one of his own gangers to a doctor \u2014 thirty credits, and nothing in it for him.' },
    { id: 'e1-sumptown-stubs', cycle: 1, gang: 'sumptown', fighter: 'Stubs Johnson',
      action: 'To the doc',
      notes: 'Carried out of the Rendering and taken to somebody who could do something about it, with the leader walking him there. Full recovery: thirty credits, and he comes back with nothing to show for it, which is the best outcome a Goliath gets out of a doctor.' },
    { id: 'e1-sumptown-billy', cycle: 1, gang: 'sumptown', fighter: 'Billy-fo-finger',
      action: 'Died of his injuries',
      notes: 'Carried off the stacks at Rustfall Row and never seen by anybody who could help. Sumptown had one doctor\u2019s fee in the cycle and spent it on Stubs Johnson, who the leader walked there himself. Billy was left to the company\u2019s own medical arrangements and did not come out of them. He is the second death of the campaign and the first that nobody caused: a hundred and five credits off the Goliath rating, and seven fighters down to six.' },
    { id: 'e1-sumptown-dax', cycle: 1, gang: 'sumptown', fighter: 'Chain-tooth Dax',
      action: 'Working a territory',
      notes: 'Went out of action at Rustfall Row getting a Goliath back up, and spent the downtime earning. Fifteen credits and no experience in it, which is the trade.' },
    { id: 'e1-sumptown-runtbiter', cycle: 1, gang: 'sumptown', fighter: 'Runt-biter',
      action: 'Working a territory',
      notes: 'Fifteen credits off the company ground, and the last of the downtime Sumptown had to hand out. Of the seven who started the cycle, Billy-fo-finger did not survive it, Stubs Johnson was walked to a doctor, Grub Knuckle spent his on a level, and Dunny Smokestack is the one the company found nothing for.' },
    { id: 'e1-sumptown-grub-advance', cycle: 1, gang: 'sumptown', fighter: 'Grub Knuckle',
      action: 'Advance: Fast Shot',
      notes: 'The level the Gunner came out of the Rendering with, and the last thing Sumptown had left to do with cycle one. Eight on two dice, which buys a secondary skill, and what he took was Fast Shot.' },
    { id: 'e1-bjorn-okri-escort', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Okri Goldhands',
      action: 'Medical escort: Sven Silverhorn',
      notes: 'The company champion spent the whole of the downtime carrying the medic to somebody who could do for them what they do for everybody else. Fifty credits out of the stash, and the Hollowbore finally stops costing Bjorn H.C.L.F anything.' },
    { id: 'e1-bjorn-sven-recovery', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Sven Silverhorn',
      action: 'Full recovery',
      notes: 'Carried out of the Hollowbore critically injured and carried to a doc by Okri Goldhands. Came back off the slab with nothing lasting on the sheet at all.' },
    { id: 'e1-bjorn-bowling-ball', cycle: 1, gang: 'bjorn-prospectors', fighter: 'The Iron Bowling Ball',
      action: 'Training', xp: 2,
      notes: 'The only Prospector who came out of both games standing, and the only one with nothing else to do with the downtime. Two points, and a level out of them.' },
    { id: 'e1-bjorn-bowling-ball-advance', cycle: 1, gang: 'bjorn-prospectors', fighter: 'The Iron Bowling Ball',
      action: 'Advance: Rain of Blows',
      notes: 'The level the training bought, and what came back off the roll was not a characteristic but a habit. The Exo-Driller already had the arms for it; now it swings twice as often. Ten credits on the rating.' },
    { id: 'e1-bjorn-kadri', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Kadri Cromson',
      action: 'Working a territory',
      notes: 'Up out of the dark from the Blind Magazine and straight onto the company ground. Fifteen credits for the cycle and no experience in it, which is the trade.' },
    { id: 'e1-bjorn-dorin', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Dorin Fyrskyr',
      action: 'Fresh recruit',
      notes: 'Signed on at the end of the cycle with a long rifle and an infra-sight, which is the first thing in the company that can hurt anybody past two dozen inches. No downtime of his own to spend.' },
    { id: 'e1-bjorn-alaric', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Alaric Drenger',
      action: 'Working a territory',
      notes: 'One game and one point of experience to the Digger\u2019s name, and a cycle spent earning rather than learning. Fifteen credits for it.' },

    { id: 'e1-bjorn-ironbeard', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Bjorn Ironbeard',
      action: 'In recovery \u2014 no action',
      notes: 'The Charter Master went down at the Hollowbore and came up Enfeebled. A fighter in recovery spends the downtime recovering and does nothing else with it, so the company ran the cycle without its own name on the ground.' },
    { id: 'e1-bjorn-vikram', cycle: 1, gang: 'bjorn-prospectors', fighter: 'Vikram Azril',
      action: 'In recovery \u2014 no action',
      notes: 'Hobbled at the Hollowbore and still in recovery when the downtime came round. Nothing to spend it on.' },

    { id: 'e1-resource-karl', cycle: 1, gang: 'resource-extraction', fighter: 'Karl',
      action: 'Trading post',
      notes: 'The Charter Master went in with the whole of the stash and came back with an Ammo-Jack, a medicae kit and a stim-slug stash. Nobody else in the company had anything to spend.' },
    { id: 'e1-resource-helga', cycle: 1, gang: 'resource-extraction', fighter: 'Helga',
      action: 'Working a territory',
      notes: 'Fifteen credits, and the exo-suit spent the downtime doing what it was built for rather than what the company keeps using it for.' },
    { id: 'e1-resource-daedra', cycle: 1, gang: 'resource-extraction', fighter: 'Daedra',
      action: 'Working a territory' },
    { id: 'e1-resource-alric', cycle: 1, gang: 'resource-extraction', fighter: 'Alric',
      action: 'Working a territory',
      notes: 'Two Champions and a Gunner on the ground, forty-five credits between them, which is a third of everything the company had to spend.' },
    { id: 'e1-resource-bob', cycle: 1, gang: 'resource-extraction', fighter: 'Bob',
      action: 'Training', xp: 2,
      notes: 'Thirty experience to thirty-two, and thirty-one is a level for a Brute.' },
    { id: 'e1-resource-bob-advance', cycle: 1, gang: 'resource-extraction', fighter: 'Bob',
      action: 'Advance: Movement +1',
      notes: 'Four inches to five on an Exo-Driller, which is the one number nobody expects to see move on that sheet. Ten credits: two hundred and eighty to two hundred and ninety.' },
    { id: 'e1-resource-jack', cycle: 1, gang: 'resource-extraction', fighter: 'Jack',
      action: 'Fresh recruit',
      notes: 'Hired at the trading post on the Brass Stair\u2019s terms. An Ammo-Jack keeps the company\u2019s guns fed, which matters more to a gang this size than another body with a gun.' },
    { id: 'e1-resource-norn', cycle: 1, gang: 'resource-extraction', fighter: 'Norn',
      action: 'Training', xp: 2,
      notes: 'One experience to three. The Digger needs four for a level and the cycle ended a point short.' },
    { id: 'e1-resource-nate', cycle: 1, gang: 'resource-extraction', fighter: 'Nate',
      action: 'Training', xp: 2,
      notes: 'The same three as Norn, off the same cycle of standing in the dark and not being shot at.' },

    { id: 'e1-chymist-carmine', cycle: 1, gang: 'chymist-cult', fighter: 'Carmine',
      action: 'In recovery \u2014 no action',
      notes: 'The Chem Mother went down three times in the Last Round. A fighter in recovery spends the downtime recovering and nothing else, so the Cult ran their whole post-cycle without the one who runs it.' },
    { id: 'e1-chymist-jean', cycle: 1, gang: 'chymist-cult', fighter: 'Jean',
      action: 'Totally Legal Zombification: Rosalyn',
      notes: 'The Clan Chymist is the only one in the Cult who could do it, so the whole downtime went on the table rather than on the ground \u2014 with a hand that no longer closes properly, out of the Rendering. Fifteen credits the Cult did not earn, and a Death Maiden they did.' },
    { id: 'e1-chymist-curie', cycle: 1, gang: 'chymist-cult', fighter: 'Curie',
      action: 'Working a territory' },
    { id: 'e1-chymist-kizzmekia', cycle: 1, gang: 'chymist-cult', fighter: 'Kizzmekia',
      action: 'Working a territory',
      notes: 'Two of Sumptown out of action in the Rendering and then a cycle on the ground for fifteen credits. The Blade Maiden hit the level in the game and spent the downtime earning.' },
    { id: 'e1-chymist-claire', cycle: 1, gang: 'chymist-cult', fighter: 'Claire',
      action: 'Working a territory' },
    { id: 'e1-chymist-marie', cycle: 1, gang: 'chymist-cult', fighter: 'Marie',
      action: 'Training', xp: 2,
      notes: 'The only Escher who spent the cycle learning instead of earning, and the two points were exactly what the Chem Wytch needed: twenty-three to twenty-five, and a level out of it.' },
    { id: 'e1-chymist-rosalyn', cycle: 1, gang: 'chymist-cult', fighter: 'Rosalyn',
      action: 'Died, and raised as a Death Maiden',
      notes: 'Carried out of the Last Round with a critical injury and nobody got them to a doctor in time. House Escher does not always let that be the end of it: what the Cult brought back out of the downtime is a Death Maiden, and the sheet is not the one they had. Jean did the work.' },

    { id: 'e1-precinct-hazard', cycle: 1, gang: 'precinct-22', fighter: 'Specialist Hazard',
      action: 'Training', xp: 2,
      notes: 'Seventeen experience to nineteen, and nineteen is level six. Both Specialists trained, and both of them came out of it a level up on the same number.' },
    { id: 'e1-precinct-ian', cycle: 1, gang: 'precinct-22', fighter: 'Specialist Ian',
      action: 'Training', xp: 2,
      notes: 'Seventeen to nineteen, the same as Hazard off the same downtime. Two Patrol Officers who went into the cycle level with each other and came out of it level again.' },
    { id: 'e1-precinct-jones', cycle: 1, gang: 'precinct-22', fighter: 'Sergeant Daniel "Backbreaker" Jones',
      action: 'Working a territory',
      notes: 'On the roster at Rustfall Row and in nobody’s report of it. The downtime went on the ground instead, which is the first thing the Sergeant has on the sheet.' },
    { id: 'e1-precinct-johnson', cycle: 1, gang: 'precinct-22', fighter: 'Cave Johnson',
      action: 'Working a territory',
      notes: 'Gassed at Rustfall Row, up again with nothing lasting, and straight back out onto Palanite ground.' },
    { id: 'e1-precinct-azazel', cycle: 1, gang: 'precinct-22', fighter: 'Azazel the Unbroken',
      action: 'Working a territory',
      notes: 'A Sanctioned Wyrd put to work collecting. Fifteen credits, and the advance was paid for out of the Writ Room rather than out of this.' },
    { id: 'e1-precinct-jamie', cycle: 1, gang: 'precinct-22', fighter: 'Jamie Burton',
      action: 'Working a territory' },
    { id: 'e1-precinct-daniel', cycle: 1, gang: 'precinct-22', fighter: 'daniel',
      action: 'Working a territory',
      notes: 'The other Rookie, who has not been fielded yet and spent the cycle earning anyway.' },
    { id: 'e1-precinct-uriel', cycle: 1, gang: 'precinct-22', fighter: 'Precinct Captain Uriel',
      action: 'Trading post',
      notes: 'One of the Precinct\u2019s two slots at the post, and the Captain spent it on a Palanite combi-boltgun with a grenade launcher under it. Sixty credits. The boltgun it replaces went down the line to the new Sergeant rather than into the lockup.' },
    { id: 'e1-precinct-heemeyer', cycle: 1, gang: 'precinct-22', fighter: 'Sergeant Marvin Heemeyer',
      action: 'Trading post',
      notes: 'The other slot, and three things came back up it: a combat shotgun, a hand flamer and an autopistol, ninety credits the lot. None of them spent a night in the lockup.' },

    { id: 'e1-archeo-skorgen', cycle: 1, gang: 'archeo-3', fighter: 'Skorgen "Fixer" Plasen',
      action: 'Working a territory',
      notes: 'The Prime out on the Breach with the rest of them. Fifteen credits, and no experience in it.' },
    { id: 'e1-archeo-krell', cycle: 1, gang: 'archeo-3', fighter: 'Krell "Crackles" Rache',
      action: 'Working a territory' },
    { id: 'e1-archeo-olro', cycle: 1, gang: 'archeo-3', fighter: 'Olro "Needles" Reval (aka HELP ME)',
      action: 'Working a territory' },
    { id: 'e1-archeo-kirsche', cycle: 1, gang: 'archeo-3', fighter: 'Kirsche "Deathwish" Pashkel',
      action: 'Working a territory',
      notes: 'Four Teks and a Prime on the ground, sixty credits between them, which is what paid for the Sniper.' },
    { id: 'e1-archeo-spydr', cycle: 1, gang: 'archeo-3', fighter: 'Spydr 17',
      action: 'Training', xp: 2,
      notes: 'Thirty-two experience to thirty-four. The level came out of the Writ Room rather than out of this, and the two points go on top of it.' },
    { id: 'e1-archeo-reil', cycle: 1, gang: 'archeo-3', fighter: '0 (Reil Volen)',
      action: 'Training', xp: 2,
      notes: 'Three to five, and five is level two for the Subtek.' },
    { id: 'e1-archeo-gristel', cycle: 1, gang: 'archeo-3', fighter: 'Gristel "Skarper II" Kabel',
      action: 'Fresh recruit',
      notes: 'Sworn in this cycle, so there was no downtime for him to spend.' },
    { id: 'e1-archeo-yurgen', cycle: 1, gang: 'archeo-3', fighter: 'Yurgen "Clamps" Holstien',
      action: 'Fresh recruit' },
    { id: 'e1-archeo-krum', cycle: 1, gang: 'archeo-3', fighter: 'Krum "Plinks" Worstel',
      action: 'Fresh recruit' },

    { id: 'e1-chymist-marie-roll', cycle: 1, gang: 'chymist-cult', fighter: 'Marie',
      action: 'Advancement roll: 9',
      notes: 'The level the training bought, and a nine on the table for it.' },
    { id: 'e1-chymist-marie-advance', cycle: 1, gang: 'chymist-cult', fighter: 'Marie',
      action: 'Advance: Mentor (Savant)',
      notes: 'Taken off the Savant set, and it is the third Mentor in the Cult \u2014 Carmine and Jean have both had it since the start. The Chem Wytch who has spent the cycle keeping people alive can now hand what she knows to somebody else. Ten credits: a hundred and twenty-five to a hundred and thirty-five.' },
    { id: 'e1-chymist-kizzmekia-roll', cycle: 1, gang: 'chymist-cult', fighter: 'Kizzmekia',
      action: 'Advancement roll: 9',
      notes: 'The same number as Marie off the same table, for the level earned the hard way in the Rendering.' },
    { id: 'e1-chymist-kizzmekia-advance', cycle: 1, gang: 'chymist-cult', fighter: 'Kizzmekia',
      action: 'Advance: Fearsome (Brawn)',
      notes: 'Two Goliaths on the floor in the Rendering, one of them off a counter-charge she was not supposed to survive, and the Reach has drawn its own conclusion. Fifteen credits: a hundred and fifty to a hundred and sixty-five.' },
    { id: 'e1-archeo-spydr-roll', cycle: 1, gang: 'archeo-3', fighter: 'Spydr 17',
      action: 'Advancement roll: 6',
      notes: 'Twenty-nine experience to thirty-two in the Writ Room, which is level eight for the Arachni-Rig, and a six to spend on it.' },
    { id: 'e1-precinct-azazel-roll', cycle: 1, gang: 'precinct-22', fighter: 'Azazel the Unbroken',
      action: 'Advancement roll: 10',
      notes: 'One point for turning up in the Writ Room was all it took, and the best roll of the five came off it.' },
    { id: 'e1-precinct-jamie-roll', cycle: 1, gang: 'precinct-22', fighter: 'Jamie Burton',
      action: 'Advancement roll: 4',
      notes: 'Three experience to five, which is level two for the rookie who planted the evidence at Rustfall Row. A four to spend.' },
    { id: 'e1-precinct-jamie-advance', cycle: 1, gang: 'precinct-22', fighter: 'Jamie Burton',
      action: 'Advance: Marksman',
      notes: 'The four bought a primary skill, and the first thing on an otherwise empty sheet is the one that makes the shot. Ten credits on the cost: forty-five to fifty-five.' },
    { id: 'e1-precinct-azazel-advance', cycle: 1, gang: 'precinct-22', fighter: 'Azazel the Unbroken',
      action: 'Advance: Willpower +1',
      notes: 'Willpower 7 to 8, which for a Sanctioned Wyrd is the characteristic the whole sheet runs on. Five credits on the cost: fifty-five to sixty.' },
    { id: 'e1-precinct-ian-roll', cycle: 1, gang: 'precinct-22', fighter: 'Specialist Ian',
      action: 'Advancement roll: 2',
      notes: 'The lowest number on the table, and the only one that takes the choice away: a primary skill drawn at random rather than picked.' },
    { id: 'e1-precinct-ian-advance', cycle: 1, gang: 'precinct-22', fighter: 'Specialist Ian',
      action: 'Advance: Hip Shooting (random)',
      notes: 'Out of the hat came Hip Shooting, which on a Gunner with a concussive carbine means moving and firing in the same breath. Five credits rather than ten, because nobody chose it: sixty-five to seventy.' },
    { id: 'e1-precinct-hazard-roll', cycle: 1, gang: 'precinct-22', fighter: 'Specialist Hazard',
      action: 'Advancement roll: 7',
      notes: 'The commonest number on the table, and like Ian\u2019s two it hands the choice to the dice rather than to the player.' },
    { id: 'e1-precinct-hazard-advance', cycle: 1, gang: 'precinct-22', fighter: 'Specialist Hazard',
      action: 'Advance: Marksman (random)',
      notes: 'Drawn at random and it came up Marksman, which is the second one in the Precinct \u2014 the Captain has had it all along. Five credits: a hundred and fifteen to a hundred and twenty.' },
    { id: 'e1-archeo-spydr-advance', cycle: 1, gang: 'archeo-3', fighter: 'Spydr 17',
      action: 'Advance: Initiative +1',
      notes: 'The six off the Writ Room spent on reflexes. Initiative 3 to 4 on a rig that weighs what this one weighs, and ten credits on the cost: three hundred and fifty to three hundred and sixty.' },
    { id: 'e1-archeo-reil-roll', cycle: 1, gang: 'archeo-3', fighter: '0 (Reil Volen)',
      action: 'Advancement roll: 9',
      notes: 'Level two for the Subtek, bought with two points of training, and a nine on the table for it.' },
    { id: 'e1-archeo-reil-advance', cycle: 1, gang: 'archeo-3', fighter: '0 (Reil Volen)',
      action: 'Advance: Ballistic Skill +1',
      notes: 'The nine went on the eye. 5+ to 4+, and fifteen credits on the cost.' },

    /* Cycle two. Six of the nine were fit to act: Slippery Jack was on
       a slab, and Puffball and Reishi were still in recovery off the
       first fight for the Long Odds.

       A fighter who goes to a doctor can come back marked, which is a
       lasting injury that is on no battle record because it did not
       happen in a battle. It goes in `injury` here, spelled the way the
       injury table spells it, and the statline reads it exactly as it
       reads one off a floor. */
    { id: 'e2-mycelium-fly-agaric-advance', cycle: 2, gang: 'mycelium', fighter: 'Fly Agaric',
      action: 'Advance: Ballistic Skill +1',
      notes: 'The level the Phantom came out of cycle two with, and a nine on the table for it. 3+ to 2+, which is the best ballistic skill anybody in the Reach has, and fifteen credits on the cost — the same nine that bought Reil Volen an eye in cycle one.' },
    { id: 'e2-mycelium-fly-agaric', cycle: 2, gang: 'mycelium', fighter: 'Fly Agaric',
      action: 'Medical escort: Slippery Jack',
      notes: 'Thirty credits and nothing in it for him. The Phantom is one of three in the Section who has never been carried off a floor, and what he did with the one action he had was walk the one who nearly did not get up at all to somebody who could do something about it.' },
    { id: 'e2-mycelium-slippery-jack', cycle: 2, gang: 'mycelium', fighter: 'Slippery Jack',
      action: 'To the doc',
      injury: 'Eye Injury (-1 Ballistic Skill)',
      notes: 'Carried out of the Long Odds in critical condition and walked to a doctor by Fly Agaric at the turn of the cycle. He came off the slab, which is more than Billy-fo-finger managed in cycle one, and it cost him an eye. Thirty credits for a leader the Section would otherwise have lost, and a point of ballistic skill that does not come back.' },
    { id: 'e2-mycelium-ergot', cycle: 2, gang: 'mycelium', fighter: 'Ergot',
      action: 'Training', xp: 2,
      notes: 'Training is the only end-of-cycle action a beast can take, and the wyrm has now taken it in both cycles it has been alive for. Two points, nineteen to twenty-one, and no level in it: the Psychoteric Wyrm wants twenty-five and will be two cycles getting there at this rate.' },
    { id: 'e2-mycelium-amanita', cycle: 2, gang: 'mycelium', fighter: 'Amanita',
      action: 'Training', xp: 2,
      notes: 'Twelve to fourteen, and the second point was the one that counted: thirteen is level five, which is where a fighter stops being a Rookie. The Shadow who was written down with a single experience at the start of the campaign is a Gang Member, and she is the first Prospect in the Reach to get there. Both Shadows needed one point and training pays two, so a point went nowhere on each of them.' },
    { id: 'e2-mycelium-galerina', cycle: 2, gang: 'mycelium', fighter: 'Galerina',
      action: 'Training', xp: 2,
      notes: 'Nine to eleven, which clears ten and buys level four. The other Shadow, one point behind her all campaign and still one point behind her: they were written down together on one experience apiece, they have trained in both cycles, and there has never been more than three points between them.'},
    { id: 'e2-mycelium-destroying-angel', cycle: 2, gang: 'mycelium', fighter: 'Destroying Angel',
      action: 'Trading post',
      notes: 'The Section’s slot at the post, and the Nacht-Ghul walked it for the second cycle running — she fetched the power sword in cycle one and handed it to Fly Agaric. Fifteen credits of territory work given up to go, which is what the trip costs before anything is bought: the Section had the doctor’s thirty out of the stash this downtime and went to the counter anyway.' },
    { id: 'e2-mycelium-death-cap', cycle: 2, gang: 'mycelium', fighter: 'Death Cap',
      action: 'Working a territory',
      notes: 'The other fifteen. The Psy-Gheist took two levels off cycle two and was still five short of a third, so there was nothing in training for him and the Section put him to work. Every fighter who could act has now acted: five on themselves, two on the ground, and the two in recovery on nothing.'},
    { id: 'e2-mycelium-ergot-advance', cycle: 2, gang: 'mycelium', fighter: 'Ergot',
      action: 'Advance: Sprint',
      notes: 'The level the training bought, and a six on the table, which buys a primary skill. The wyrm took Sprint. It already burrows and it is already the fastest thing the Section put on a floor; what it does not have is permission to go anywhere, because the leash runs twelve inches and no further. Ten credits on the cost, and the first skill on a sheet that had three special rules and nothing else.'},
    { id: 'e2-mycelium-puffball-advance', cycle: 2, gang: 'mycelium', fighter: 'Puffball',
      action: 'Advance: Overwatch',
      notes: 'A level off the Long Odds and a six on the table for it, which is a primary skill, and the Ghost took Overwatch. He already has Gunfighter and a flechette pistol in each hand; what he does not have any more is the hand. The Long Odds left him a point of weapon skill short and in recovery for the rest of the cycle, and a fighter who cannot be relied on to close is a fighter who waits instead. Ten credits on the cost, and the second Overwatch in the Section after Galerina.'},
    { id: 'e2-mycelium-death-cap-advance-1', cycle: 2, gang: 'mycelium', fighter: 'Death Cap',
      action: 'Advance: Psychotic Lure (random)',
      notes: 'The first of two levels the Psy-Gheist took off cycle two. A four on the table buys a primary skill off a set the player does not choose, and what came out of the hat was Psychotic Lure: a model within six inches and in sight of her goes next, whether or not its own gang wanted it to. She already carries Cacophony of Silence and Whispers in the Dark, so the Section now have a fighter who can take the quiet away and then decide whose turn it is. Five credits rather than ten, because it was drawn rather than chosen.'},
    /* The first promotion in the Reach. Rank changes every fourth level,
       and a fighter crossing into a new one does not roll: a Prospect
       reaching level five trades the Prospect subtype for Ganger, keeps
       everything else on the card, and takes a specialism with the skill
       that comes with it. */
    { id: 'e2-mycelium-death-cap-advance-2', cycle: 2, gang: 'mycelium', fighter: 'Death Cap',
      action: 'Promoted: Ganger, Tech specialist (Munitioneer)',
      notes: 'The second level, and nothing was rolled for it. Thirteen experience is level five, level five is a rank, and a rank is where a Prospect stops being one. Death Cap is a Ganger: the Prospect subtype goes and everything else stays, so the Psy-Gheist is still a Fighter and still a Wyrd. What she took with the rank is Tech, and Munitioneer with it. She is the first fighter in the Reach to be promoted — fourteen experience off a sheet that was written down with four — and she got there by being set alight twice on the floor of the Long Odds and standing up both times.'},
    { id: 'e2-mycelium-amanita-advance-1', cycle: 2, gang: 'mycelium', fighter: 'Amanita',
      action: 'Advance: Sprint',
      notes: 'An eight on two dice buys a skill off a secondary set, and the Shadow took Sprint. She already starts the game somewhere nobody put her, on the Infiltrate she took in cycle one; now she gets out of there faster as well. Fifteen credits, which is what a secondary costs and half again what a primary does. The third Sprint in the Section, after the Phantom and the wyrm.' },
    { id: 'e2-mycelium-puffball-harness', cycle: 2, gang: 'mycelium', fighter: 'Puffball',
      action: 'Re-equipped: The Voidshell Harness',
      notes: 'Off the Destroying Angel, who carried it for a cycle. The Ghost came out of the Long Odds with a hand that no longer closes and now wears the thing that came out of the same room \u2014 once a battle, a 2+ save against a single attack, and it takes priority over everything. A hundred and fifty of rating moves with it, so the Section is still two thousand and forty-five.' },
    { id: 'e2-mycelium-amanita-advance-2', cycle: 2, gang: 'mycelium', fighter: 'Amanita',
      action: 'Promoted: Ganger, Gunner specialist (Hip Shooting)',
      notes: 'The second promotion of the downtime and the second in the campaign, an hour after the first. Amanita is a Ganger: the Prospect subtype goes, the grudge stays, and what she took with the rank is Gunner, with Hip Shooting on it — which on a Shadow carrying a grav gun means she no longer has to stand still to use it. She was written down with one experience and no skills at the start of the campaign. She finishes cycle two with fourteen, three skills, a better eye than she started with, and a standing hatred of both Ironhead companies.'},
    { id: 'e2-mycelium-galerina-advance-1', cycle: 2, gang: 'mycelium', fighter: 'Galerina',
      action: 'Advance: Infiltrate',
      notes: 'A five on the table buys a primary skill, and the other Shadow took Infiltrate — the same skill Amanita took in cycle one, which is the fourth time the two of them have ended up holding the same thing. Ten credits on the cost. A Shadow with a heavy flamer who starts the game wherever she likes is a different proposition from one who has to walk there.'},
    { id: 'e2-mycelium-galerina-advance-2', cycle: 2, gang: 'mycelium', fighter: 'Galerina',
      action: 'Advance: Backstab (random)',
      notes: 'The second level of the cycle and a four on the table for it, which is a primary skill off a set the player does not choose. Out of the hat came Backstab: every melee weapon she carries gains a point of strength against anybody engaged with more than one model. Five credits rather than ten, because it was drawn. The Section now have three skills on a Shadow who turned up to her first three games and watched.',
      audit: 'Galerina carries a stub gun and a heavy flamer and no melee weapon at all, so Backstab does nothing until somebody buys her a knife. A fighting knife is five credits at the Trading Post and carries the trait already.' },

    /* Precinct House 22's downtime. Ten officers, and the only one who
       did nothing is the one who could not: the Captain was carried off
       the floor of the Undercroft and spent the cycle in recovery. */
    { id: 'e2-precinct-uriel', cycle: 2, gang: 'precinct-22', fighter: 'Precinct Captain Uriel',
      action: 'In recovery — no action',
      notes: 'Carried off the floor of the Undercroft when Resource Extraction LLC took it, and the Precinct spent the downtime without its Captain. He is the only officer on the sheet who did not act, and the only one who had seventy-five credits spent on him: a Hardcase cyber-mastiff, bought for a man who was not well enough to collect it himself.' },
    { id: 'e2-precinct-heemeyer', cycle: 2, gang: 'precinct-22', fighter: 'Sergeant Marvin Heemeyer',
      action: 'Training', xp: 2,
      notes: 'The Sergeant who put choke gas out of a Subjugator launcher onto a Prospect under a collapsed hab, back on the range for the second cycle running.' },
    { id: 'e2-precinct-jones', cycle: 2, gang: 'precinct-22', fighter: 'Sergeant Daniel "Backbreaker" Jones',
      action: 'Trading post',
      notes: 'One of the Precinct\u2019s two slots at the post. Jones worked a territory in cycle one and went to the counter in cycle two; the Captain, who went to the counter in cycle one, was in no condition to go anywhere.' },
    { id: 'e2-precinct-ironwood', cycle: 2, gang: 'precinct-22', fighter: 'Patrolman Sergeant Ironwood',
      action: 'Trading post',
      notes: 'The other slot, and the first downtime action Ironwood has taken: he was sworn in at the end of cycle one and has not been on a floor since. He turns up Connected, which is what makes a second trip to the counter worth giving a Champion to.' },
    { id: 'e2-precinct-hazzard', cycle: 2, gang: 'precinct-22', fighter: 'Specialist Hazard',
      action: 'Training', xp: 2,
      notes: 'The Precinct\u2019s sniper, trained in both cycles, and the only officer on the sheet whose advance this downtime can be read straight off his own experience.' },
    { id: 'e2-precinct-burton', cycle: 2, gang: 'precinct-22', fighter: 'Jamie Burton',
      action: 'Working a territory',
      notes: 'Fifteen credits. The Prospect has collected in both cycles and has not been on a floor since the Writ Room.' },
    { id: 'e2-precinct-azazel', cycle: 2, gang: 'precinct-22', fighter: 'Azazel the Unbroken',
      action: 'Working a territory',
      notes: 'A Sanctioned Wyrd put to work collecting for the second cycle running, and for the second cycle running the advance was paid for out of something other than this.' },
    { id: 'e2-precinct-daniel', cycle: 2, gang: 'precinct-22', fighter: 'daniel',
      action: 'Working a territory',
      notes: 'Fifteen credits. The juve has collected in both cycles and has still never been written onto a battle sheet — one experience at the start of the campaign and one experience now, which is the quietest card in the Reach.' },
    { id: 'e2-precinct-johnson', cycle: 2, gang: 'precinct-22', fighter: 'Cave Johnson',
      action: 'Working a territory',
      notes: 'Fifteen credits, and the third cycle in a row the Brawler has been put on the ground rather than on the range.' },
    { id: 'e2-precinct-ian', cycle: 2, gang: 'precinct-22', fighter: 'Specialist Ian',
      action: 'Working a territory',
      notes: 'Fifteen credits. The Gunner trained in cycle one and collected in cycle two, which is the reverse of what Jones did, and the two of them swapped places on the detail.' },

    /* Three advances off a downtime where only one of the three has a
       level behind it in the log. See the audit on the roll lines. */
    { id: 'e2-precinct-azazel-roll', cycle: 2, gang: 'precinct-22', fighter: 'Azazel the Unbroken',
      action: 'Advancement roll: 12',
      notes: 'Twelve on two dice, which is the best roll anybody in the Reach has made in two cycles of downtime. Azazel made a ten in cycle one and a twelve in cycle two: the Sanctioned Wyrd has now had the two highest rolls in the campaign on consecutive sheets.',
      audit: 'Precinct House 22 have not filed fighter experience for b15-writ-room or b16-relumen, both cycle two. Azazel reads eleven experience in the log, which is level four with level five at thirteen, so the level behind this roll is in one of those two unfiled games.' },
    { id: 'e2-precinct-azazel-advance', cycle: 2, gang: 'precinct-22', fighter: 'Azazel the Unbroken',
      action: 'Advance: Paroxysm (Malstrain wyrd power)',
      notes: 'A twelve buys something no table has a line for, and what the Wyrd came back with is a second wyrd power: Paroxysm, off the Malstrain discipline. The Precinct are the Palanite enforcers of the Reach and they now have a sanctioned psyker on the payroll carrying a power out of the thing the Palanites exist to put down.' },
    { id: 'e2-precinct-heemeyer-roll', cycle: 2, gang: 'precinct-22', fighter: 'Sergeant Marvin Heemeyer',
      action: 'Advancement roll: 11',
      notes: 'Eleven on two dice, the second best roll of the Precinct\u2019s downtime and the second best in the Reach after the one Azazel made an hour earlier.',
      audit: 'Heemeyer reads fifty experience in the log plus two for training, which is level ten with level eleven at sixty-one, so the level behind this roll is in b15-writ-room or b16-relumen — neither of which has had its fighter experience filed.' },
    { id: 'e2-precinct-heemeyer-advance', cycle: 2, gang: 'precinct-22', fighter: 'Sergeant Marvin Heemeyer',
      action: 'Advance: Wounds +1',
      notes: 'A wound rather than a skill, which is the rarest thing on the advance table and the first one taken in the campaign. Heemeyer is a Champion with a Subjugator launcher who has been on every floor the Precinct have stood on, and he is now harder to put off one.' },
    { id: 'e2-precinct-hazzard-roll', cycle: 2, gang: 'precinct-22', fighter: 'Specialist Hazard',
      action: 'Advancement roll: 9',
      notes: 'Nine on two dice. Twenty-four experience and two off the range makes twenty-six, which clears twenty-five and buys level seven — the one advance on this sheet that the log already accounts for.' },
    { id: 'e2-precinct-hazzard-advance', cycle: 2, gang: 'precinct-22', fighter: 'Specialist Hazard',
      action: 'Advance: Ballistic Skill +1',
      notes: 'The Precinct\u2019s sniper got better at the one thing he is for. Fifteen credits on the cost, and it comes a cycle after the night at the Undercroft where he did not hit anything at all.' },

    { id: 'e2-precinct-uriel-roll', cycle: 2, gang: 'precinct-22', fighter: 'Precinct Captain Uriel',
      action: 'Advancement roll: 2',
      notes: 'The lowest number on two dice, and the Captain is the highest-rated body in the Reach. A two buys a primary skill the player does not choose. He crossed the line for it at the Mess Shack — seventy-four on the sheet against a floor of seventy-three — and then spent the whole of the downtime on a slab after the Undercroft, so this is a level he has been carrying unspent since the middle of the cycle.' },
    { id: 'e2-precinct-uriel-advance', cycle: 2, gang: 'precinct-22', fighter: 'Precinct Captain Uriel',
      action: 'Advance: Hip-shooting (random)',
      notes: 'Out of Shooting, and drawn rather than picked, so five credits rather than ten. He may now move and fire a Basic, Special or Heavy weapon in the same activation at a penalty, which is a strange thing to hand a man who spent the cycle being carried. Specialist Ian drew the same skill in cycle one, so the Precinct now have two who can do it.' },

    /* Bjorn H.C.L.F's cycle two, and the whole of it turns on one slab.
       Okri Goldhands came off the Cog Market with a critical injury that
       was never written into the log, so for three weeks nothing on the
       board was asking for the doctor the company could not afford to
       skip. */
    { id: 'e2-bjorn-sven-escort', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Sven Silverhorn',
      action: 'Medical escort: Okri Goldhands',
      notes: 'The second time these two have made this walk and the second time it has gone the other way round. Okri carried the medic to a doc at the end of cycle one; the medic carried Okri at the end of cycle two. Sven is the company’s own Medic and still could not do this one himself, which is the whole joke of the Reach’s doctors.' },
    { id: 'e2-bjorn-okri-doc', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Okri Goldhands',
      action: 'To the doc', injury: 'Head Injury (-1 Leadership)',
      notes: 'A three on the table: stabilised, and not recovered. The company keep their Drill Master, which is what the thirty credits bought and the only thing that mattered, but he does not walk out of it. Fifty-six on the lasting injuries put a head injury on him — a point of leadership gone and not coming back — and he is in recovery to the end of the cycle on top of it. Sven Silverhorn made the same walk in cycle one and came off the slab with nothing at all. Okri has now paid for both of them.' },
    { id: 'e2-bjorn-bowling-ball', cycle: 2, gang: 'bjorn-prospectors', fighter: 'The Iron Bowling Ball',
      action: 'Training', xp: 2,
      notes: 'Trained in both cycles and carried off nothing in either. The Exo-Driller put three of Sola Dosis on the floor of I-18 on its own and came back to the shed to practise.' },
    { id: 'e2-bjorn-bowling-ball-advance', cycle: 2, gang: 'bjorn-prospectors', fighter: 'The Iron Bowling Ball',
      action: 'Advance: +1 Toughness',
      notes: 'Twenty credits. The Exo-Driller crossed thirty-seven experience during the cycle, which is the ninth rank, and the rank is what buys the roll — nothing comes off the sheet for it. A ten on the Advancement table offers Strength or Toughness and the player took Toughness, so the machine fights on six. It is the only advance anybody in the company has taken all campaign, and it went to the one fighter on the roster who has never been carried off a floor.' },
    { id: 'e2-bjorn-ironbeard', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Bjorn Ironbeard',
      action: 'Working a territory',
      notes: 'Fifteen credits. The company lost the Witchseed to Mycelium Section this cycle for a hundred and twenty, and the man whose name is on the company went out collecting to make it back.' },
    { id: 'e2-bjorn-vikram', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Vikram Azril',
      action: 'Working a territory',
      notes: 'Fifteen credits. Out cold on the stalls at the Cog Market and up again with nothing lasting, which is the third time this campaign he has gone down and walked away from it.' },
    { id: 'e2-bjorn-dorin', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Dorin Fyrskyr',
      action: 'Working a territory',
      notes: 'Fifteen credits. Carried off the Five Ways Mess with a grievous wound and back on a floor inside the same cycle — one of two Squats who came off the Cog Market standing.' },
    { id: 'e2-bjorn-alaric', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Alaric Drenger',
      action: 'Working a territory',
      notes: 'Fifteen credits, and a point of leadership short since the Cog Market. He is also the one who came out of the panelling at I-18 with the Obscuroptikon, which is the best thing anybody in the company did all cycle.' },

    /* 'Sola Dosis' Chymist Cult's cycle two. Seven of the ten could not
       take an action at all — six in recovery and one in a cell — and the
       three who could spent the whole of what the ground paid, and more,
       on buying their way out of exactly that problem. */
    { id: 'e2-chymist-carmine', cycle: 2, gang: 'chymist-cult', fighter: 'Carmine',
      action: 'Bionics fitted', injury: 'Bionics fitted (+1 Toughness)',
      notes: 'Enfeebled off the Weeping Still, a point of Toughness gone, and the Chem Mother spent the downtime recovering while her own Rogue Doc cut the weakness out and put machinery in its place. The Toughness comes back. The plus one here is not an injury: it is the minus one from the Weeping Still being cancelled, written the same way so the sheet does the arithmetic instead of somebody retyping a statline. Fitting bionics removes a lasting injury outright rather than offsetting it, and cancelling the minus one is how that reads on a sheet that derives every statline from the log.' },
    { id: 'e2-chymist-bonepipe', cycle: 2, gang: 'chymist-cult', fighter: 'Dr. The Bonepipe',
      action: 'Fitting bionics: Carmine',
      notes: 'The Cult bought the Bonepipe in cycle one for sixty credits and named a territory after him. This is the cycle he paid for himself: a Rogue Doc spending his own downtime on the only fighter in the Cult who cannot be replaced. Fitting bionics is fifty credits, and a Rogue Doc on the roster takes fifty off it, so the surgery cost the Cult nothing and the stash still lands on zero. Sixty credits in cycle one, and he has now saved them sixty in one afternoon.' },
    { id: 'e2-chymist-jean', cycle: 2, gang: 'chymist-cult', fighter: 'Jean',
      action: 'Working a territory',
      notes: 'Fifteen credits, and one of only two in the Cult standing well enough to go out and collect it.' },
    { id: 'e2-chymist-claire', cycle: 2, gang: 'chymist-cult', fighter: 'Claire',
      action: 'Working a territory',
      notes: 'Fifteen credits. The other one.' },
    { id: 'e2-chymist-marie', cycle: 2, gang: 'chymist-cult', fighter: 'Marie',
      action: 'Ransomed out of captivity',
      notes: 'Taken at the Dust Quarter and bought back for ten credits, which is the cheapest thing that happened to the Cult all cycle. A Chem Wytch worth a hundred and sixty went for the price of a stiletto knife and change.' },
    { id: 'e2-chymist-rosalyn', cycle: 2, gang: 'chymist-cult', fighter: 'Rosalyn',
      action: 'In recovery — no action',
      notes: 'Enfeebled off the Weeping Still, the same night as the Chem Mother. Only one of them had a doctor spend his downtime on her.' },
    { id: 'e2-chymist-curie', cycle: 2, gang: 'chymist-cult', fighter: 'Curie',
      action: 'In recovery — no action',
      notes: 'Carried off the Fallen Dome with a grievous wound.' },
    { id: 'e2-chymist-kizzmekia', cycle: 2, gang: 'chymist-cult', fighter: 'Kizzmekia',
      action: 'In recovery — no action',
      notes: 'Carried off the Fallen Dome with a grievous wound, alongside Curie and Caterina. Three of the Cult went down on one floor.' },
    { id: 'e2-chymist-paracelsis', cycle: 2, gang: 'chymist-cult', fighter: 'Paracelsis',
      action: 'In recovery — no action',
      notes: 'Carried off the Weeping Still with a grievous wound. Fifty credits of Shivver, and the cheapest body in the Cult is the one they could least afford to leave on a floor.' },
    { id: 'e2-chymist-caterina', cycle: 2, gang: 'chymist-cult', fighter: 'Caterina',
      action: 'In recovery — no action',
      notes: 'Carried off the Fallen Dome with a grievous wound, in her first cycle on the roster, and still took two levels off it.' },

    /* Six advances across five fighters, bought by a gang that had three
       fighters able to stand. */
    { id: 'e2-chymist-jean-advance', cycle: 2, gang: 'chymist-cult', fighter: 'Jean',
      action: 'Advance: Save +1',
      notes: 'Twenty credits, the dearest single advance anybody in the Reach has taken this campaign. The Clan Chymist is now the hardest thing in the Cult to put down that is not the Chem Mother herself.' },
    { id: 'e2-chymist-curie-advance', cycle: 2, gang: 'chymist-cult', fighter: 'Curie',
      action: 'Advance: Intelligence +1',
      notes: 'Five credits, bought off a floor in the Fallen Dome. Intelligence is rolled against rather than counted up, so the advance takes the number down: the player has her on 5.',
      audit: 'Intelligence is written without a plus, so it is counted up rather than rolled against and an advance raises it. The book gives an Escher Chem Wytch a base of 7, so this takes Curie to 8. The player asked for 5, which does not fall out of 7 in either direction — most likely their sheet prints Intelligence as a target number. Filed at 8 on the arbitrator' + String.fromCharCode(8217) + 's rule; say the word and it goes back.' },
    { id: 'e2-chymist-kizzmekia-advance', cycle: 2, gang: 'chymist-cult', fighter: 'Kizzmekia',
      action: 'Advance: Rain of Blows',
      notes: 'Ten credits. The roll came up Fearsome, which bought her nothing — she took Fearsome (Brawn) in cycle one and the sheet would have carried it twice — so the player spent it again and chose Rain of Blows out of Combat. Combat is a Primary set for a Blade Maiden, so a chosen skill out of it is the ten the roll allowed. Filed as Acrobatic first, on the player’s earlier word; Rain of Blows replaces it and costs the same, so nothing moves on the rating.' },
    { id: 'e2-chymist-claire-advance', cycle: 2, gang: 'chymist-cult', fighter: 'Claire',
      action: 'Advance: Sharpshooter (random)',
      notes: 'Drawn rather than chosen, so five credits rather than ten. The Gun Maiden got the one skill on the sheet that is entirely about shooting things a long way off.' },
    { id: 'e2-chymist-caterina-perfect-strike', cycle: 2, gang: 'chymist-cult', fighter: 'Caterina',
      action: 'Advance: Perfect Strike',
      notes: 'Ten credits, chosen. The first of two levels the Apprentice took off a cycle she spent on her back.' },
    { id: 'e2-chymist-caterina-sprint', cycle: 2, gang: 'chymist-cult', fighter: 'Caterina',
      action: 'Advance: Sprint',
      notes: 'Ten credits, chosen. The second. Thirty-five credits of Prospect now carries seventy credits of advances on top of what she was bought for.' },
    { id: 'e2-bjorn-kadri', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Kadri Cromson',
      action: 'Working a territory',
      notes: 'Listed for the fifth collection detail, taken off it, and put back on. She was carried off twice in one cycle and came up from both with nothing lasting, which is not recovery — it is a Drill-Kyn having a bad fortnight. Fifteen credits for the company and no experience in it, the same trade she took in cycle one. The eighth of the eight, and the company worked every one of them.' },

    /* Team 3's cycle two. Six trained, three worked, and seven ranks
       came out of it \u2014 more advancement in one post-cycle than the
       rest of the Reach has managed in two cycles put together. */
    { id: 'e2-archeo-skorgen', cycle: 2, gang: 'archeo-3', fighter: 'Skorgen "Fixer" Plasen',
      action: 'Training', xp: 2,
      notes: 'Seventy-one to seventy-three, and seventy-three is the twelfth rank. The Prime trained his way onto the roll rather than fighting his way onto it.' },
    { id: 'e2-archeo-krell', cycle: 2, gang: 'archeo-3', fighter: 'Krell "Crackles" Rache',
      action: 'Trading Post',
      notes: 'Four rarity rather than two: the Trading Post action pays two and Connected pays two more, and Connected is one of the two skills he took this same post-cycle. The company spent all four on a las cannon.' },
    { id: 'e2-archeo-spydr', cycle: 2, gang: 'archeo-3', fighter: 'Spydr 17',
      action: 'Training', xp: 2,
      notes: 'The only action an Arachni-Rig has. Forty-three to forty-five, on top of a rank it had already crossed on the floor.' },
    { id: 'e2-archeo-olro', cycle: 2, gang: 'archeo-3', fighter: 'Olro "Needles" Reval (aka HELP ME)',
      action: 'Working a territory',
      notes: 'Fifteen credits. The Medic has not been on a floor since cycle one and has thirteen experience to show for the campaign, which is exactly what he was bought with.' },
    { id: 'e2-archeo-gristel', cycle: 2, gang: 'archeo-3', fighter: 'Gristel "Skarper II" Kabel',
      action: 'Training', xp: 2,
      notes: 'Eighteen to twenty, and nineteen is the sixth rank, so the two points are the whole of the level.' },
    { id: 'e2-archeo-yurgen', cycle: 2, gang: 'archeo-3', fighter: 'Yurgen "Clamps" Holstien',
      action: 'Training', xp: 2,
      notes: 'Eighteen to twenty, the same two points and the same rank as Gristel. Both of them walked onto the Lower Yard as Teks with thirteen and came off it levelling.' },
    { id: 'e2-archeo-krum', cycle: 2, gang: 'archeo-3', fighter: 'Krum "Plinks" Worstel',
      action: 'Working a territory',
      notes: 'Fifteen credits, and the Sniper spent the money on himself: two hundred and twenty credits of las cannon and las-projector went onto his sheet in the same post-cycle.' },
    { id: 'e2-archeo-kirsche', cycle: 2, gang: 'archeo-3', fighter: 'Kirsche "Deathwish" Pashkel',
      action: 'Working a territory',
      notes: 'Fifteen credits.' },
    { id: 'e2-archeo-reil', cycle: 2, gang: 'archeo-3', fighter: '0 (Reil Volen)',
      action: 'Training', xp: 2,
      notes: 'Five to seven, and seven is the third rank for the Subtek. Reil has never earned a point in a battle \u2014 both of his levels came out of the training shed.' },

    /* Seven rolls, all of them witnessed by Sumptown's player. */
    { id: 'e2-archeo-skorgen-roll', cycle: 2, gang: 'archeo-3', fighter: 'Skorgen "Fixer" Plasen',
      action: 'Advancement roll: 3',
      notes: 'A three reads Cool or Willpower, and a player may take any result they rolled high enough for, so the Prime took the two: Leadership.' },
    { id: 'e2-archeo-skorgen-advance', cycle: 2, gang: 'archeo-3', fighter: 'Skorgen "Fixer" Plasen',
      action: 'Advance: Leadership +1',
      notes: 'Five credits. Eight to nine on a Prime who already carries Inspiring, which is the best Leadership in the Reach now bar none.' },
    { id: 'e2-archeo-krell-roll', cycle: 2, gang: 'archeo-3', fighter: 'Krell "Crackles" Rache',
      action: 'Advancement roll: 8' },
    { id: 'e2-archeo-krell-connected', cycle: 2, gang: 'archeo-3', fighter: 'Krell "Crackles" Rache',
      action: 'Advance: Connected',
      notes: 'Fifteen credits, a chosen Secondary. It paid for itself in the same post-cycle: two extra rarity on the Trading Post action, which is half the las cannon.' },
    { id: 'e2-archeo-spydr-roll', cycle: 2, gang: 'archeo-3', fighter: 'Spydr 17',
      action: 'Advancement roll: 9' },
    { id: 'e2-archeo-spydr-advance', cycle: 2, gang: 'archeo-3', fighter: 'Spydr 17',
      action: 'Advance: Ballistic Skill +1',
      notes: 'Fifteen credits. 4+ to 3+ on a rig carrying a twin-linked heavy las carbine with Rapid Fire (3). It is the single most expensive dice the company has rolled.' },
    { id: 'e2-archeo-gristel-roll', cycle: 2, gang: 'archeo-3', fighter: 'Gristel "Skarper II" Kabel',
      action: 'Advancement roll: 5' },
    { id: 'e2-archeo-gristel-advance', cycle: 2, gang: 'archeo-3', fighter: 'Gristel "Skarper II" Kabel',
      action: 'Advance: Fast Shot',
      notes: 'Ten credits, a chosen Primary. Shooting is a Primary set for a Tek, which is why it is ten and not fifteen.' },
    { id: 'e2-archeo-yurgen-roll', cycle: 2, gang: 'archeo-3', fighter: 'Yurgen "Clamps" Holstien',
      action: 'Advancement roll: 4',
      notes: 'A four reads Cool or Willpower and the player took the two instead, the same way the Prime did.' },
    { id: 'e2-archeo-yurgen-advance', cycle: 2, gang: 'archeo-3', fighter: 'Yurgen "Clamps" Holstien',
      action: 'Advance: Intelligence +1',
      notes: 'Five credits. Seven to eight.' },
    { id: 'e2-archeo-reil-roll', cycle: 2, gang: 'archeo-3', fighter: '0 (Reil Volen)',
      action: 'Advancement roll: 8' },
    { id: 'e2-archeo-heugh', cycle: 2, gang: 'archeo-3', fighter: 'Heugh “Goblin” Maan',
      action: 'Fresh recruit',
      notes: 'Sworn in during the post-cycle, so there was no downtime for him to spend. Thirteen experience on the sheet the day he arrived, which is more than three of the Teks who have fought all campaign.' },
    { id: 'e2-sumptown-drak', cycle: 2, gang: 'sumptown', fighter: 'Drak',
      action: 'Post-cycle: Medical escort (Grub Knuckle)',
      notes: 'The second time this leader has spent his own downtime walking one of his gangers to a doctor \u2014 he did it for Stubs Johnson after the Rendering. He came out of the Lower Yard with Impressive Scars and a point of Leadership, and spent the cycle on an errand.' },
    { id: 'e2-sumptown-dax', cycle: 2, gang: 'sumptown', fighter: 'Chain-tooth Dax',
      action: 'Recovery',
      notes: 'Hobbled by Krell in single combat in the Lower Yard. A point of Movement gone for good and the cycle gone with it.' },
    { id: 'e2-sumptown-dunny', cycle: 2, gang: 'sumptown', fighter: 'Dunny Smokestack',
      action: 'Post-cycle: Work territory' },
    { id: 'e2-sumptown-grub', cycle: 2, gang: 'sumptown', fighter: 'Grub Knuckle',
      action: 'Doctor: survived on a 5',
      notes: 'Spydr stamped on him in the Lower Yard and the dice called it a Critical Injury, which kills without a visit to a doctor in the post-cycle. Drak paid the thirty and carried him in. He lives, and spends the cycle in Recovery.' },
    { id: 'e2-sumptown-runtbiter', cycle: 2, gang: 'sumptown', fighter: 'Runt-biter',
      action: 'Post-cycle: Work territory' },
    { id: 'e2-sumptown-stubs', cycle: 2, gang: 'sumptown', fighter: 'Stubs Johnson',
      action: 'Post-cycle: Work territory' },
    { id: 'e2-sumptown-wally', cycle: 2, gang: 'sumptown', fighter: 'Wally Sump-Sucker',
      action: 'Post-cycle: Work territory',
      notes: 'Spent his own fifteen and more on a cleaver, and handed his fighting knife down to Grub Knuckle. Same strength, but a point of armour penetration and a second damage die for a man who still has no kills to his name.' },
    { id: 'e2-sumptown-krang', cycle: 2, gang: 'sumptown', fighter: 'Krang the Iron Dome',
      action: 'Fresh recruit',
      notes: 'Hired on the settlement discount and handed SlugHead Krell\u2019s combat shotgun and dirt bike out of the stash, plus a cleaver. The only thing bought new for him was a five-credit fighting knife.' },
    { id: 'e2-sumptown-mungo', cycle: 2, gang: 'sumptown', fighter: 'Mungo Meat-Fist',
      action: 'Fresh recruit (Brute)',
      notes: 'Strength six on the sheet, seven with the mutated fists, eight on a charge, and three attacks before the chems add D3 more. The gamble is in the chem die: a natural one drops him to a single attack for the round. Twenty-five experience the day he arrived and a Loner, so he fights at the edge of the crew \u2014 which is what two hundred and twenty credits buys.' },
    { id: 'e2-sumptown-drak-roll', cycle: 2, gang: 'sumptown', fighter: 'Drak',
      action: 'Advancement roll: 9',
      notes: 'Seventy-nine experience, which is level twelve, and the one rank the Forge Tyrant gained this cycle. Eighteen of that total came off two games: eight in the Powder Room and seven at the Cog Market.' },
    { id: 'e2-sumptown-drak-advance', cycle: 2, gang: 'sumptown', fighter: 'Drak',
      action: 'Advance: Weapon Skill +1',
      notes: 'Fifteen credits. 3+ to 2+, which is the ceiling \u2014 no advance, no bionic and nothing a doctor can do will take a Weapon Skill past it. Drak is the first fighter in the Reach to reach the maximum on any characteristic, and he reached it on the one he has been winning with: the power hammer put a champion and a beast out of the Powder Room and Okri Goldhands out of the Cog Market.' },
    { id: 'e2-sumptown-dunny-roll', cycle: 2, gang: 'sumptown', fighter: 'Dunny Smokestack',
      action: 'Advancement roll: 6' },
    { id: 'e2-sumptown-dunny-advance', cycle: 2, gang: 'sumptown', fighter: 'Dunny Smokestack',
      action: 'Advance: Movement +1',
      notes: 'Ten credits. Four inches to five, and the second Goliath leg this cycle to change in a hurry \u2014 Chain-tooth Dax lost one to Hobbled in the Lower Yard on the same night. The company now has one ganger who walks five and a champion who walks three.' },
    { id: 'e2-sumptown-grub-roll', cycle: 2, gang: 'sumptown', fighter: 'Grub Knuckle',
      action: 'Advancement roll: 8' },
    { id: 'e2-sumptown-grub-advance', cycle: 2, gang: 'sumptown', fighter: 'Grub Knuckle',
      action: 'Advance: Marksman',
      notes: 'Fifteen credits, a chosen Secondary. Shooting is Secondary for a Bruiser, so the eight pays for it exactly. A hundred and twenty-five credits of ganger now carries Hip-shooting, Fast Shot and Marksman, which is three Shooting skills on a man who spent this post-cycle on a doctor\u2019s table needing a five to live.' },
    { id: 'e2-sumptown-runtbiter-roll', cycle: 2, gang: 'sumptown', fighter: 'Runt-biter',
      action: 'Advancement roll: 4',
      notes: 'A four reads Cool or Willpower, and the player took the two instead \u2014 the same choice Yurgen Holstien and Skorgen Plasen made on Team 3 in the same downtime. The two is a random Primary skill, and Brawn is the only Primary set a Bruiser has.' },
    { id: 'e2-sumptown-runtbiter-advance', cycle: 2, gang: 'sumptown', fighter: 'Runt-biter',
      action: 'Advance: Bull Charge (random)',
      notes: 'Five credits, drawn rather than chosen. One on a D6 is the first skill in Brawn, which is Bull Charge: on a charge his close combat weapons gain Knockback (6+) and resolve at one Strength higher. A charging cleaver at Strength four with Furious Charge already on the card is the single most violent thing a Sumptown ganger can do, and the dice handed it to the man who found the evidence in the Powder Room.' },
    /* Resource Extraction LLC. Two criticals, two doctors, and the
       third promotion in the Reach. */
    { id: 'e2-resource-karl-escort', cycle: 2, gang: 'resource-extraction', fighter: 'Karl',
      action: 'Medical escort: Helga' },
    { id: 'e2-resource-daedra-escort', cycle: 2, gang: 'resource-extraction', fighter: 'Daedra',
      action: 'Medical escort: Norn' },
    { id: 'e2-resource-helga-doc', cycle: 2, gang: 'resource-extraction', fighter: 'Helga',
      action: 'Full recovery',
      notes: 'Helga charged Claire down across the condenser floor in the exo-rig, put the Gun Maiden out of the fight and was carried off it herself in critical condition. A three on the doctor\u2019s table is the band that stabilises and maims; the fifty-credit surcharge made it a four and she walks away clean. The Exo Master is the only fighter in the Reach to have gone in critical and come out with nothing on the card.' },
    { id: 'e2-resource-norn-doc', cycle: 2, gang: 'resource-extraction', fighter: 'Norn',
      action: 'To the doc', injury: 'Hobbled (-1 Movement)',
      notes: 'Mycelium Section left him on the floor of the Long Odds in critical condition and the company paid the bare thirty. A two stabilises and maims, and the three off the fifties lines is Hobbled. The Digger keeps his place in the gang and loses an inch of it \u2014 the second Hobbled of the cycle, after Chain-tooth Dax in the Lower Yard, and the second argument this post-cycle made for the fifty credits Helga got and he did not.' },
    { id: 'e2-resource-nate-recovery', cycle: 2, gang: 'resource-extraction', fighter: 'Nate',
      action: 'In recovery \u2014 no action',
      notes: 'A grievous wound out of the Undercroft, which is not a critical injury and needs no doctor. He spends the cycle on his back and still comes out of it the most improved fighter in the Reach.' },
    { id: 'e2-resource-alric-recovery', cycle: 2, gang: 'resource-extraction', fighter: 'Alric',
      action: 'In recovery \u2014 no action' },
    { id: 'e2-resource-bob-training', cycle: 2, gang: 'resource-extraction', fighter: 'Bob', xp: 2,
      action: 'Training',
      notes: 'Fifty-six experience to fifty-eight. The Exo-Driller has trained in both cycles and is the only fighter in the Reach who has.' },
    { id: 'e2-resource-jack-training', cycle: 2, gang: 'resource-extraction', fighter: 'Jack', xp: 2,
      action: 'Training',
      notes: 'Twenty to twenty-two. The Ammo-Jack crossed level six on the way.' },
    { id: 'e2-resource-bob-advance-1', cycle: 2, gang: 'resource-extraction', fighter: 'Bob',
      action: 'Advance: Fast Shot',
      notes: 'Fifteen credits, a Secondary. Shooting is Secondary for a Vartijan Exo-Driller, so the seven or eight that buys it is the cheapest roll that reaches. Bob went from level eight to level ten inside one cycle, which is two ranks and two rolls, and nobody else in the Reach gained two this downtime except Nate on the same sheet.' },
    { id: 'e2-resource-bob-advance-2', cycle: 2, gang: 'resource-extraction', fighter: 'Bob',
      action: 'Advance: Weapon Skill +1',
      notes: 'Fifteen credits. 4+ to 3+ on three hundred and twenty credits of exo-rig that already carries Juggernaut and Bulging Biceps. The player rolled both of these on physical dice, which is worth recording because the two together are the heaviest downtime any single fighter has had in two cycles.' },
    { id: 'e2-resource-nate-advance-1', cycle: 2, gang: 'resource-extraction', fighter: 'Nate',
      action: 'Advance: Movement +1',
      notes: 'Ten credits. Five inches to six, on a Digger who already had the longest legs in the company.' },
    { id: 'e2-resource-nate-advance-2', cycle: 2, gang: 'resource-extraction', fighter: 'Nate',
      action: 'Advance: Fearsome',
      notes: 'Fifteen credits, a Secondary off Brawn, which is the only Secondary set a Digger has. The third Fearsome in the Reach after Kizzmekia and Helga.' },
    { id: 'e2-resource-nate-advance-3', cycle: 2, gang: 'resource-extraction', fighter: 'Nate',
      action: 'Advance: Iron Jaw',
      notes: 'Fifteen credits, the second Secondary off Brawn in the same downtime. Toughness counts as two higher against a close combat hit with no armour penetration, which on a three-toughness Prospect is the difference between being punched down and not.' },
    { id: 'e2-resource-nate-promote', cycle: 2, gang: 'resource-extraction', fighter: 'Nate',
      action: 'Promoted: Ganger, Scout specialist (Clamber)',
      notes: 'The third promotion in the Reach and the first outside Mycelium Section. Sixteen experience is level five, level five is a rank, and a rank is where a Prospect stops being one \u2014 nothing is rolled for it and the specialism brings its own skill, so Clamber comes with Scout rather than off a set a Digger can reach. Nate was written down with one experience and no skills at the start of the campaign. He finishes cycle two with sixteen, four skills, six inches of movement and two hundred and forty credits against the two hundred he was carrying, having been put on the floor for the first time in the Undercroft holding three of Mycelium Section off on his own.' },
    { id: 'e2-resource-norn-advance', cycle: 2, gang: 'resource-extraction', fighter: 'Norn',
      action: 'Advance: Willpower +1',
      notes: 'Five credits. Five to six on the Digger who came off the floor of the Long Odds in critical condition and lost an inch at the doctor\u2019s. The rank and the limp came out of the same night.' },
    { id: 'e2-resource-jack-advance', cycle: 2, gang: 'resource-extraction', fighter: 'Jack',
      action: 'Advance: Iron Will',
      notes: 'Fifteen credits, a Secondary, settled by the arbitrator \u2014 Savant is a Secondary set for an Ammo-Jack, which no table we hold covers. Iron Will is the second in the company after Karl\u2019s, and the Ammo-Jack is outside Dauntless, so it is the only thing keeping him steady when somebody goes down beside him.' },
    { id: 'e2-resource-nova', cycle: 2, gang: 'resource-extraction', fighter: 'Nova',
      action: 'Fresh recruit',
      notes: 'The second fighter in the Reach bought on a settlement discount this cycle, after Krang the Iron Dome. Fifteen credits of Prospect, and the company did the sensible thing with the hundred and seventy-five of weaponry they bought in the same breath: it went to Helga, who hits on a three, and Nova stands up carrying the gem extractor and the Ironhead combat shotgun the Exo Master handed down. A hundred and twenty credits of Exo-Kyn for fifteen. The exo-suit comes with her and makes her immune to Blaze and Rad-phage; Nerves of Steel comes with the Exo-Kyn as well, and she is outside nothing \u2014 Dauntless covers her too.' },
    { id: 'e2-bjorn-alaric-roll', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Alaric Drenger',
      action: 'Advancement roll: 6' },
    { id: 'e2-bjorn-alaric-advance', cycle: 2, gang: 'bjorn-prospectors', fighter: 'Alaric Drenger',
      action: 'Advance: Fast Shot',
      notes: 'Six buys a point of Initiative or Movement, but a player may take any result they rolled high enough for, and five is a Primary skill. Shooting is Primary for a Digger and Fast Shot is a Shooting skill, so it is his to take. Both results cost ten credits, so the value is the same either way.' },
    { id: 'e2-archeo-reil-advance', cycle: 2, gang: 'archeo-3', fighter: '0 (Reil Volen)',
      action: 'Advance: Overwatch',
      notes: 'Fifteen credits, a chosen Secondary. Twenty credits of Subtek now carries thirty credits of advances and a las sub-carbine, and has still never scored a point on a floor.' },

    /* Out of the lockup rather than out of the market. */
    { id: 'e2-archeo-krell-pheromones', cycle: 2, gang: 'archeo-3', fighter: 'Krell "Crackles" Rache',
      action: 'Re-equipped: Psychofamile Pheromones',
      notes: 'Forty-five credits of rating and nothing out of stash. The vial came out of the Dust Quarter in this same cycle and has been sitting in the lockup since; Krell is the one who found it and Krell is the one carrying it.' }
  ],

  /* The log. Each battle carries one reward entry per gang that turned up,
     win or lose, and that entry is the whole record of the game for them:

       primary      credits from the primary mission
       sidejob      credits from the side job
       credits      any other credits (a concession, a consolation, a find)
       rep          reputation gained
       xp           total experience the gang earned
       takedowns    the other side's models taken out of action
       outOfAction  their own models taken out of action
       gear         anything that came back with them, as lines rather
                    than a sentence: { item, qty, value } for ordinary
                    kit, or { piece } naming an archeotech id, whose
                    name, holder and value stay on the piece instead of
                    being written down twice. value is credits apiece
       notes        anything else worth reading back, in the Reach’s own
                    voice
       unnamed      casualties this report counted and never named
       audit        bookkeeping about the record rather than about the
                    fight. Nothing renders it. See below

     Money is three fields rather than one total because the two missions
     pay separately and the arbitrator is told them separately. Everything
     the site shows — a gang's stash, its reputation, how many models it
     has put down — is added up from these, so nothing is kept twice.

     A battle nobody played carries no combat numbers: there was no game.

     fighters is the same game told one model at a time. Each line names a
     fighter off that gang's roster and says what they came out of it with:

       fighter      the name on the roster
       xp           experience that fighter earned
       takedowns    models of the other side this fighter put out of
                    action, which is where a kill rate comes from
       xpFor        what the experience was for, in words
       objective    true if one of those points was for standing on an
                    objective at the end of a turn. It is still part of
                    xp \u2014 it buys levels like any other point \u2014 but the
                    Heroes board takes it back out before working renown,
                    because a model that stood on a crate did nothing to
                    the other gang to earn it. The book pays it once per
                    model per battle, so it is a flag and not a count
       outOfAction  true if they went out of action
       injury       a lasting condition off the injury table, and only
                    that: something that is still on the sheet next
                    cycle. Out Cold, In Recovery and going down at all
                    are states, not conditions, and belong in note
       note         anything else worth reading back, in the Reach’s own
                    voice
       audit        bookkeeping about the record rather than about the
                    fight. Nothing renders it

     The page is read in the Reach’s own voice and the prose stays in
     it. Who filed what and when, whose player wrote which number, what
     the record used to say before somebody corrected it, which logs no
     longer exist: all of that is about the running of the campaign and
     not about the fight, and nobody opening the log came to read it.
     It goes in `audit`, which is kept in the data and never drawn, so
     nothing is lost and nothing out of character reaches the page.
     When a note mixes the two, split it rather than choosing.

     The gang's own xp on the record above is the total, not a sum the
     site works out, because a gang can earn experience no fighter is
     credited with.

     What a fighter is paid, which is the thing that has been got
     wrong twice and should be read before filing anything:

       turning up            1
       an objective          1 apiece
       a serious injury      1, whoever it lands on. A leader or a
                             champion is worth no more than a juve
                             for being hurt
       out of action         2 for a regular fighter, 3 for a leader
                             or a champion. This is the only place
                             rank is worth anything

     Four lines in the log do not follow it, all four let stand by
     the arbitrator rather than corrected:

       the Iron Bowling Ball\u2019s three at the Blind Magazine, which is
       two for seriously injuring a champion;

       Bob\u2019s two for putting Mycelium Section\u2019s leader out of action
       at the Long Odds;

       Claire\u2019s two for putting an Exo Master out of action on the
       condensers;

       Jean\u2019s two for seriously injuring Bjorn Ironbeard at I-18.

     The middle two were filed before the table was corrected. Jean\u2019s
     was filed after it, audited, and allowed anyway \u2014 the arbitrator
     let the Escher player keep the point because that gang has lost
     five fights out of five this cycle and been carried off the floor
     in numbers every time. All four reports stand as their players
     wrote them. They have been found by audit once already. They are
     not errors. Leave them. */

  battles: [
    { id: 'b1-bonepipe',
      date: '2026-11-15',
      cycle: 1,
      scenario: 'Challenge declined',
      territory: 'the-bonepipe',
      participants: ['chymist-cult', 'mycelium'],
      winner: 'chymist-cult',
      /* nobody came, so nobody played: it settles the ground but counts
         as no battle fought for either side */
      played: false,
      /* rolled after the challenge settled: credits each, and the point of
         reputation that goes with taking the ground */
      rewards: [
        { gang: 'chymist-cult', credits: 50, rep: 1 },
        { gang: 'mycelium',     credits: 30 }
      ],
      summary: 'The Chymist Cult called Mycelium Section out over the Rogue Doc. Mycelium Section did not come, and the doc has new patrons.' },

    { id: 'b2-harvest-yard',
      date: '2026-11-15',
      cycle: 1,
      scenario: 'Defence conceded',
      territory: 'harvest-yard',
      participants: ['sumptown', 'chymist-cult'],
      winner: 'sumptown',
      played: false,
      rewards: [
        { gang: 'sumptown', credits: 60, rep: 1 },
        { gang: 'chymist-cult', credits: 20 }
      ],
      summary: 'Sumptown Industries called for the Corpse Farm and the Chymist Cult stood down rather than hold the gate. The vats are under Goliath management by the end of the shift.' },

    { id: 'b3-brass-stair',
      date: '2026-11-15',
      cycle: 1,
      scenario: 'Defence conceded',
      territory: 'brass-stair',
      participants: ['resource-extraction', 'chymist-cult'],
      winner: 'resource-extraction',
      played: false,
      rewards: [
        { gang: 'resource-extraction', credits: 40, rep: 1 },
        { gang: 'chymist-cult',        credits: 30 }
      ],
      summary: 'Second concession of the cycle. Resource Extraction LLC counted the crates on the dry landings, found nobody arguing, and filed the claim.' },

    { id: 'b4-hollowbore',
      date: '2026-11-20',
      cycle: 1,
      scenario: 'Expedition',
      territory: 'i-07',
      participants: ['mycelium', 'bjorn-prospectors'],
      winner: 'mycelium',
      played: true,
      rewards: [
        { gang: 'mycelium', primary: 40, sidejob: 10, rep: 1, xp: 14, takedowns: 4, outOfAction: 0,
          gear: [{ item: 'Respirator', qty: 2, value: 15, note: 'Off the dead, on the way back up' }],
          fighters: [
            { fighter: 'Slippery Jack',    xp: 2, takedowns: 1, xpFor: 'Turning up, and putting one of them out of action' },
            { fighter: 'Destroying Angel', xp: 9, takedowns: 3,
              tookOut: ['Bjorn Ironbeard'],
              xpFor: 'Turning up; one for seriously injuring the Charter Master and three more for putting him out of action; two apiece for two more of them',
              note: 'Three of the four Squats who went down are on this one line. Slippery Jack had the fourth.' },
            { fighter: 'Amanita',          xp: 1, xpFor: 'Turning up' },
            { fighter: 'Galerina',         xp: 1, xpFor: 'Turning up' },
            { fighter: 'Puffball',         xp: 1, xpFor: 'Turning up' }
          ] },
        { gang: 'bjorn-prospectors', primary: 40, xp: 6, takedowns: 0, outOfAction: 4,
          fighters: [
            { fighter: 'Bjorn Ironbeard',       xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Enfeebled (-1 Toughness)', note: 'Into recovery.' },
            { fighter: 'Kadri Cromson',         xp: 1, xpFor: 'Turning up',
              outOfAction: true, note: 'Out cold, and came up with nothing lasting.' },
            { fighter: 'Sven Silverhorn',       xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Critical injury', note: 'Needs a doctor.' },
            { fighter: 'Vikram Azril',          xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Hobbled (-1 Movement)', note: 'Into recovery.' },
            { fighter: 'The Iron Bowling Ball', xp: 2, xpFor: 'Turning up, and seriously injuring one of theirs',
              note: 'Last of the Prospectors left standing, and finished the side job on the way out.' }
          ] }
      ],
      summary: 'First holding in the deep anyone has walked. Mycelium Section beat the Bjorn Prospectors to the seam and found it worked out but breathable: a mine, a side job paid on the way out, and no archeotech anywhere in it. Four Squats went down in the dark and Mycelium Section lost nobody at all. Three of the four are Destroying Angel, who came back up worth ten experience alone. The ground itself goes on the map unheld — the expedition charted it, it did not claim it.' },

    { id: 'b5-rustfall-row',
      date: '2026-11-20',
      cycle: 1,
      scenario: 'Challenge',
      territory: 'rustfall-row',
      participants: ['precinct-22', 'sumptown'],
      winner: 'precinct-22',
      played: true,
      rewards: [
        /* Precinct 22's own report, one officer at a time. Jones and daniel
           were on the roster and are not in it: no experience was credited
           to either, so neither has a line. */
        { gang: 'precinct-22', primary: 20, sidejob: 20, rep: 1, xp: 23, takedowns: 1, outOfAction: 1,
          notes: 'The side job was a frame, and Jamie Burton did the planting \u2014 a Rookie, one game into the service. The illicit substance sits on Sumptown ground where the Palanites can find it whenever they choose to, which gives them a reason to come back legally.',
          fighters: [
            { fighter: 'Precinct Captain Uriel',     xp: 6 },
            { fighter: 'Sergeant Marvin Heemeyer',   xp: 4 },
            { fighter: 'Specialist Hazard',          xp: 4, takedowns: 1,
              xpFor: 'Turning up, a serious injury and a Sumptown fighter put down' },
            { fighter: 'Specialist Ian',             xp: 4 },
            { fighter: 'Cave Johnson',               xp: 1, outOfAction: true,
              note: 'Gassed and went down, and came up with nothing lasting. Under observation for the foreseeable future.' },
            { fighter: 'Azazel the Unbroken',        xp: 2 },
            { fighter: 'Jamie Burton',               xp: 2, xpFor: 'Turning up, and the side job' }
          ] },
        /* Sumptown\u2019s side, filed two cycles late. Three of the seven
           did not walk out of it under their own power. */
        { gang: 'sumptown', primary: 20, xp: 12, takedowns: 1, outOfAction: 3,
          notes: 'Twenty credits for turning up and losing it, and the side job went unfinished. Both of the big names went down with the kitchen: the Forge Tyrant and the Forge Boss both spent the rest of the cycle getting over it, and Billy went to a doc.',
          fighters: [
            { fighter: 'Drak', xp: 1, xpFor: 'Turning up', outOfAction: true,
              note: 'The Forge Tyrant went down on his own ground and spent the downtime recovering from it.' },
            { fighter: 'Chain-tooth Dax', xp: 2, outOfAction: true,
              xpFor: 'Turning up, and one for getting somebody back on their feet',
              note: 'Got a Goliath back up and then went down himself.' },
            { fighter: 'Dunny Smokestack', xp: 4, takedowns: 1,
              xpFor: 'Turning up, an objective held, and an Enforcer put out of action' },
            { fighter: 'Grub Knuckle', xp: 2, xpFor: 'Turning up, and an objective held' },
            { fighter: 'Runt-biter', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Stubs Johnson', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Billy-fo-finger', xp: 1, xpFor: 'Turning up', outOfAction: true,
              note: 'Carried off the stacks and taken to a doctor.' }
          ] }
      ],
      summary: 'The call the arbitrator let stand, and the Enforcers made it pay. Precinct 22 cleared the stacks off Sumptown Industries and the kitchen at the bottom now serves whoever the Palanites say it serves.' },

    { id: 'b6-relumen',
      date: '2026-11-20',
      cycle: 1,
      scenario: 'Expedition',
      territory: 'i-04',
      participants: ['archeo-3', 'mycelium'],
      winner: 'archeo-3',
      played: true,
      rewards: [
        { gang: 'archeo-3', primary: 20, sidejob: 20, credits: 15, rep: 2, xp: 14, takedowns: 3, outOfAction: 0, gear: [{ piece: 'servo-arc-claw' }],
          notes: 'The fifteen came with the discovery, along with the point of reputation for lighting the stack.',
          fighters: [
            { fighter: 'Skorgen "Fixer" Plasen', xp: 2, objective: true, xpFor: 'Standing on an objective, and the point for turning up' },
            { fighter: 'Krell "Crackles" Rache', xp: 5, takedowns: 1, objective: true, tookOut: ['Slippery Jack'],
              xpFor: 'Three for putting the leader out of action, one for an objective, one for turning up' },
            { fighter: 'Spydr 17', xp: 4, takedowns: 1,
              tookOut: ['Destroying Angel'],
              xpFor: 'Three for putting Destroying Angel out of action, one for turning up' },
            { fighter: 'Skarper "Gofer" Raleski', xp: 2, objective: true, xpFor: 'Standing on an objective, and the point for turning up' },
            { fighter: 'Kirsche "Deathwish" Pashkel', xp: 1, xpFor: 'Turning up',
              note: 'Ran out of ammunition while missing exclusively.' }
          ] },
        { gang: 'mycelium', primary: 10, xp: 7, takedowns: 0, outOfAction: 3,
          fighters: [
            { fighter: 'Slippery Jack', xp: 2, objective: true, xpFor: 'An objective, and the point for turning up',
              outOfAction: true, injury: 'Enfeebled (-1 Toughness)' },
            { fighter: 'Destroying Angel', xp: 1, xpFor: 'Turning up',
              outOfAction: true, note: 'Out cold, and came up with nothing lasting.' },
            { fighter: 'Amanita', xp: 1, xpFor: 'Turning up',
              note: 'Bottled out and ran, which is not the same as being carried off: she left the board on her own legs with nothing on her.',
              audit: 'Team 3 claimed no experience for her and would have taken two had they put her down, which is what settles it. The gang record counted her as the third casualty from cycle one until cycle two, when the arbitrator placed that body on Puffball instead.' },
            { fighter: 'Galerina', xp: 2, objective: true, xpFor: 'An objective, and the point for turning up' },
            { fighter: 'Puffball', xp: 1, xpFor: 'Turning up',
              outOfAction: true, note: 'Out cold, and came up with nothing lasting. He is the third of the three Mycelium Section counted off the floor at Relumen, and for a cycle and a half the record had the body against Amanita instead.' }
          ] }
      ],
      summary: 'Archeo-Acquisitions Team 3 beat Mycelium Section off the approach and then did what Van Saar do: read the fault, cleared it, and brought the stack back up. One rep for the fight and one for the light, twenty credits for the win, twenty for the side job and fifteen for lighting the place at all. The claw came out of a maintenance cradle nobody had opened.' },

    { id: 'b7-blind-magazine',
      cycle: 1,
      scenario: 'Expedition',
      territory: 'i-06',
      participants: ['resource-extraction', 'bjorn-prospectors'],
      winner: 'resource-extraction',
      played: true,
      rewards: [
        /* Off the Resource Extraction player's own note, which covers both
           sides of the table. Nate and Norn are on the sheet and are not in
           it: no experience was credited to either, so neither has a line. */
        { gang: 'resource-extraction', credits: 55, rep: 1, xp: 14, takedowns: 2, outOfAction: 0,
          gear: [{ piece: 'servo-chirurgic-claw' }],
          notes: 'Forty credits of scrap off the floor and fifteen for finding a Bullet Den nobody had on a map, plus the point of reputation for holding the ground and a claw out of the sealed stacks.',
          fighters: [
            { fighter: 'Karl',   xp: 3, takedowns: 1,
              xpFor: 'Turning up, and two for putting one of their Drill-Kyn out of action' },
            { fighter: 'Helga',  xp: 2, xpFor: 'Turning up, and one for seriously injuring one of their gangers' },
            { fighter: 'Daedra', xp: 2, xpFor: 'Turning up, and one for seriously injuring one of their gangers' },
            { fighter: 'Alric',  xp: 2, objective: true, xpFor: 'Turning up, and standing on an objective' },
            { fighter: 'Bob',    xp: 5, takedowns: 1, objective: true,
              tookOut: ['Okri Goldhands'],
              xpFor: 'Turning up, one for an objective, and three for putting their Drill Master out of action' }
          ] },
        /* Bjorn's side came in second-hand and was filled out afterwards from
           the Prospectors' own crew list. Four models went down the shaft and
           every one of them took the point for turning up. Bjorn Ironbeard,
           Sven Silverhorn and Vikram Azril were all still in recovery from the
           Hollowbore and none of them were there. */
        { gang: 'bjorn-prospectors', credits: 40, xp: 6, takedowns: 0, outOfAction: 2,
          notes: 'A four-model crew, which is what Bjorn H.C.L.F could put underground with half the company still convalescing from the Hollowbore.',
          fighters: [
            { fighter: 'Okri Goldhands',        xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Horrid Scars',
              note: 'Put down by the Exo-Driller and the only lasting damage either company took. The scars left the Drill Master Fearsome, which is on the sheet now, and the Reach gives Okri Goldhands a wider berth for it.' },
            { fighter: 'The Iron Bowling Ball', xp: 3,
              xpFor: 'Turning up, and two for seriously injuring one of their champions' },
            { fighter: 'Kadri Cromson',         xp: 1, xpFor: 'Turning up',
              outOfAction: true,
              note: 'The Drill-Kyn Karl put down in the dark, and a full recovery out of it \u2014 nothing lasting on the sheet.' },
            { fighter: 'Alaric Drenger',        xp: 1, xpFor: 'Turning up',
              note: 'First game underground for the Digger, and the first point of experience on an otherwise empty sheet.' }
          ] }
      ],
      summary: 'Nobody meant to fight this one. Both Ironhead companies had filed on the same shaft and both sent a scouring party down the Deadfall without telling anybody, and in a sealed munitions store with no lamps lit the two crews shot at each other for a while before either worked out it was shooting at an ally. Resource Extraction LLC held the floor when the light came up and Bjorn H.C.L.F agreed to withdraw. Karl put Kadri Cromson out of action and Bob walked the Exo-Driller into Okri Goldhands, who came up with Horrid Scars and is the only lasting damage on either side \u2014 the Reach walks around the Drill Master now. Forty credits of scrap each, fifteen more and a point of reputation to the company for putting a Bullet Den on the map, and a Servo-chirurgic Claw out of the stacks. The ground itself stays unheld.' },

    { id: 'b8-last-round',
      cycle: 1,
      scenario: 'Expedition',
      territory: 'i-17',
      participants: ['mycelium', 'chymist-cult'],
      winner: 'mycelium',
      played: true,
      rewards: [
        { gang: 'mycelium', primary: 40, sidejob: 20, credits: 15, rep: 1, xp: 19, takedowns: 4, outOfAction: 0,
          notes: 'The fifteen came with putting a drinking hole on the map. Nothing else came up: Mycelium Section were out of the tunnels before anybody searched them, so the archeotech, if there is any, is still down there.',
          fighters: [
            { fighter: 'Fly Agaric',       xp: 8, takedowns: 2, objective: true,
              tookOut: ['Carmine'],
              xpFor: 'Turning up, one for an objective, two for killing a ganger, one for seriously injuring the leader and three more for finishing the leader' },
            { fighter: 'Destroying Angel', xp: 4, takedowns: 1, objective: true,
              xpFor: 'Turning up, one for an objective, and two for killing a ganger' },
            { fighter: 'Amanita',          xp: 4, takedowns: 1, objective: true,
              xpFor: 'Turning up, one for an objective, and two for killing a ganger' },
            { fighter: 'Death Cap',        xp: 1, xpFor: 'Turning up' },
            { fighter: 'Puffball',         xp: 1, xpFor: 'Turning up' },
            { fighter: 'Ergot', xp: 1, xpFor: 'Turning up' }
          ] },
        /* Four Escher went down and the report names three. The fourth is
           Marie or Curie and nothing anywhere says which: the arbitrator
           went looking in cycle two and there is no log left for this
           game. So the body is counted and the name is not, which is what
           `unnamed` is for. Do not guess one. */
        { gang: 'chymist-cult', primary: 30, sidejob: 0, credits: 0, xp: 7, takedowns: 0, outOfAction: 4,
          unnamed: 1,
          notes: 'Thirty credits for the loss, nothing for the side job and nothing for the ground. The Chem Mother emptied both poisons and two of the Wytches burned a Blood Stimm each getting the crew out. Four of the five were carried off.',
          audit: 'Four out of action, three named. The fourth is Marie or Curie and no log of this game survives to say which, so the body is counted and the name is not. Do not guess one.',
          fighters: [
            { fighter: 'Carmine',    xp: 2, objective: true, xpFor: 'Turning up, and an objective',
              outOfAction: true,
              note: 'Went down and got back up twice before the third one stuck, and spent both poisons doing it. Into recovery, with nothing lasting.' },
            { fighter: 'Marie',      xp: 2, objective: true, xpFor: 'Turning up, and an objective',
              note: 'Burned a Blood Stimm.' },
            { fighter: 'Curie',      xp: 1, xpFor: 'Turning up',
              note: 'Burned a Blood Stimm.' },
            { fighter: 'Rosalyn',    xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Critical injury',
              note: 'Will not last the week unless the Chymists do something about it.' },
            { fighter: 'Kizzmekia',  xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Bitter Enmity — Hatred (Mycelium Section)',
              note: 'Bitter Enmity on the lasting injuries, which is the roll; Hatred (Mycelium Section) is the trait it leaves behind. She came out of the drinking hole hating the Delaque by name and it is a permanent fixture of the sheet.' }
          ] }
      ],
      summary: 'The Chymist Cult went down the Deadfall after the air and Mycelium Section were waiting one wall over from the seam they charted last time. What was down there was a drinking hole, still stocked, and the Delaque held the room: four Escher went out of action and Mycelium Section lost nobody. The leader was seriously injured and then finished by the same hand. Fly Agaric did most of it and came back up worth eight experience. Nobody searched the place: the Delaque were out of the tunnels before the idea came up, so whatever archeotech is in there is still in there. Forty for the mission, twenty for the side job, fifteen for the discovery, and the ground stays unheld. The Chymist Cult took thirty for the loss and very little else: Rosalyn will not survive the week without a doctor, and Kizzmekia came back up hating Mycelium Section specifically and permanently.' },

    { id: 'b9-writ-room',
      cycle: 1,
      scenario: 'Expedition',
      territory: 'i-03',
      participants: ['archeo-3', 'precinct-22'],
      winner: 'archeo-3',
      played: true,
      rewards: [
        { gang: 'archeo-3', primary: 50, sidejob: 20, credits: 25, rep: 1, xp: 11, takedowns: 0, outOfAction: 1,
          notes: 'The twenty-five came with putting a Bounty Den on the map, and the point of reputation with holding the room. The team searched the place for archeotech and came up with nothing: if there is any in the Writ Room it is still there.',
          fighters: [
            { fighter: 'Skorgen "Fixer" Plasen', xp: 3, objective: true,
              xpFor: 'Turning up, standing on an objective, and one for getting somebody back on their feet' },
            { fighter: 'Krell "Crackles" Rache', xp: 2, objective: true,
              xpFor: 'Turning up, and standing on an objective',
              note: 'Precinct Captain Uriel planted a quantity of illicit substance on them, which is the second time this cycle Precinct 22 have left evidence on somebody rather than settle for shooting them.' },
            { fighter: 'Spydr 17', xp: 3, objective: true,
              xpFor: 'Turning up, standing on an objective, and one for seriously injuring an Enforcer' },
            { fighter: '0 (Reil Volen)', xp: 2, objective: true,
              xpFor: 'Turning up, and standing on an objective' },
            { fighter: 'Skarper "Gofer" Raleski', xp: 1, xpFor: 'Turning up',
              outOfAction: true,
              note: 'Took a Palanite shield through the head from Sergeant Marvin Heemeyer and did not get back up. The first fighter the Reach has buried, and off the Archeo-3 sheet \u2014 sixty credits of Tek and a las carbine with it.' }
          ] },
        { gang: 'precinct-22', primary: 30, sidejob: 10, xp: 10, takedowns: 1, outOfAction: 0,
          notes: 'Thirty credits for the fight and ten for the side job. Nobody on the precinct roster came up with anything lasting, and they go back on duty with a Van Saar champion on the books as carrying.',
          fighters: [
            { fighter: 'Precinct Captain Uriel', xp: 3, objective: true,
              xpFor: 'Turning up, standing on an objective, and one for seriously injuring one of theirs',
              note: 'Put Krell "Crackles" Rache down and planted a quantity of illicit substance on them before moving on. Jamie Burton did the same thing to Sumptown four games ago; this time it was the Captain personally.' },
            { fighter: 'Sergeant Marvin Heemeyer', xp: 3, takedowns: 1,
              xpFor: 'Turning up, and two for killing Skarper "Gofer" Raleski',
              note: 'Shield first, and the Van Saar Tek behind it did not survive the swing. The first kill of the campaign that stayed a kill.' },
            { fighter: 'Cave Johnson', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Azazel the Unbroken', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Jamie Burton', xp: 2, objective: true,
              xpFor: 'Turning up, and standing on an objective' }
          ] }
      ],
      summary: 'Precinct 22 filed on the deep off the back of the Pit Market and walked the Theta Run into a room full of standing writs \u2014 a Bounty Den, nailed up and unclaimed. Archeo-Acquisitions Team 3 came up out of Relumen to hold it and did. Four of the Van Saar stood on objectives and the fifth died: Sergeant Marvin Heemeyer put a shield through Skarper \u201cGofer\u201d Raleski\u2019s head, which is the first death of the campaign and sixty credits off the Archeo-3 rating. Precinct Captain Uriel put Krell \u201cCrackles\u201d Rache down and planted a quantity of illicit substance on them, which is the second time in a cycle the Enforcers have walked away with paperwork instead of a body. Fifty for the mission, twenty for the side job and twenty-five for the find; no archeotech, and the ground stays unheld.' },

    { id: 'b10-rendering',
      cycle: 1,
      scenario: 'Expedition',
      territory: 'i-05',
      participants: ['chymist-cult', 'sumptown'],
      winner: 'chymist-cult',
      played: true,
      rewards: [
        /* The Cult filed one casualty and Sumptown Industries claim three,
           with both of their scalps named and credited, so it is the
           Escher sheet that is short. Three went down; Jean is the only
           one the record names, and the other two are somewhere among
           Marie, Curie, Kizzmekia and Claire. No log of this game
           survives either. Counted, not named. */
        { gang: 'chymist-cult', primary: 20, sidejob: 20, credits: 20, rep: 1, xp: 10, takedowns: 2, outOfAction: 3,
          unnamed: 2,
          notes: 'The last twenty came off the find itself: a working corpse farm, which pays whoever is standing in it. Carmine was still in recovery from the Last Round and Rosalyn was still waiting on a doc, so the Cult went down a leader and a ganger short and won anyway. Three of the five they did take were carried off.',
          audit: 'Three out of action, one named. Sumptown Industries claim three with both of their scalps credited, so it is the Escher sheet that was short. The other two are among Marie, Curie, Kizzmekia and Claire and no log of this game survives to say which.',
          fighters: [
            { fighter: 'Jean', xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Hand Injury (-1 Weapon Skill)',
              note: 'The only Escher to go down, and the only one to come up with something lasting. The hand does not close the way it did.' },
            { fighter: 'Marie', xp: 2,
              xpFor: 'Turning up, and one for getting somebody back on their feet' },
            { fighter: 'Curie', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Kizzmekia', xp: 5, takedowns: 2,
              xpFor: 'Turning up, and two apiece for putting two of Sumptown out of action',
              note: 'Took a charge from a Goliath, was not wounded by it, and answered with a serious wound on the counter. Two out of action by the end of it, and a level with them.' },
            { fighter: 'Claire', xp: 1, xpFor: 'Turning up' }
          ] },

        /* Four Goliaths went down the tunnel, because Drak and Dax were
           still in recovery from Rustfall Row and Billy was still at the
           doc. Two of the four did not come back up standing. */
        { gang: 'sumptown', primary: 40, sidejob: 20, xp: 12, takedowns: 3, outOfAction: 2,
          notes: 'Sixty credits out of a game they lost, which is more than the Cult took off the mission itself, and the side job came in. Sumptown called for this ground and walked away from it four-handed, short a Forge Tyrant, a Forge Boss and a Bruiser before the first shot.',
          fighters: [
            { fighter: 'Dunny Smokestack', xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Hand Injury (-1 Weapon Skill)',
              note: 'Went down and came up with a hand that does not grip what it used to.' },
            { fighter: 'Grub Knuckle', xp: 7, takedowns: 2,
              xpFor: 'Turning up, one apiece for two serious injuries, and two apiece for two Escher out of action',
              note: 'Did everything Sumptown did down there. Four Escher on the floor in one game, one of them the Clan Chymist, and the Goliaths still lost the ground.' },
            { fighter: 'Runt-biter', xp: 3, takedowns: 1,
              xpFor: 'Turning up, and two for putting an Escher out of action' },
            { fighter: 'Stubs Johnson', xp: 1, xpFor: 'Turning up', outOfAction: true,
              note: 'Carried out of the Rendering and sent to a doc.' }
          ] }
      ],
      summary: 'Sumptown Industries called for ground they do not touch and the Chymist Cult walked down to hold it. What was down there was a corpse farm, still running. The Cult went in without Carmine, who was in recovery, and without Rosalyn, who was waiting on a doctor, and still only lost one fighter: Jean went out of action and came up with a hand that no longer closes properly. Kizzmekia did most of the work \u2014 took a Goliath charge without taking a wound, answered it with a serious one, and put two of Sumptown out of action before the end. Twenty for the mission, twenty for the side job, twenty off the farm, and a point of reputation. The ground stays unheld.' },

    /* No game: the Cult declined inside the cycle they called the Weeping
       Still, which is four fights they would otherwise have been in. */
    { id: 'b11-black-ledger',
      date: '2026-12-02',
      cycle: 2,
      scenario: 'Challenge declined',
      territory: 'black-ledger',
      participants: ['mycelium', 'chymist-cult'],
      winner: 'mycelium',
      played: false,
      rewards: [
        { gang: 'mycelium', credits: 20, rep: 1 },
        { gang: 'chymist-cult', credits: 10 }
      ],
      summary: 'Mycelium Section called Sola Dosis out over the Gambling Den and the Cult did not come. It is the fourth concession of the campaign and the third the Cult have made: they gave up the Harvest Yard to Sumptown and the Brass Stair to Resource Extraction in cycle one, and now the book. The only one that ever went their way was the other direction of this exact pairing \u2014 Mycelium Section did not come to the Bonepipe, and the Cult took a Rogue Doc for nothing. They had reason: they were already down for the expedition to I-18, the defence of I-15 against Team 3, and their own call on the Weeping Still, and nobody fights four. The Black Ledger passes to Mycelium Section with the reputation that comes with it, and the debts are now recorded by people who were already keeping a second set of books. Sola Dosis rolled a one for the loss and took ten credits for it, which is the smallest sum anybody has been paid for standing down: the Harvest Yard and the Brass Stair were worth twenty and thirty to them, and Mycelium got thirty for the Bonepipe.' },

    /* No game, and the first time ground in the deep has changed hands
       rather than simply been walked away from. */
    { id: 'b12-blind-magazine',
      date: '2026-12-02',
      cycle: 2,
      scenario: 'Challenge declined',
      territory: 'i-06',
      participants: ['bjorn-prospectors', 'resource-extraction'],
      winner: 'bjorn-prospectors',
      played: false,
      rewards: [
        { gang: 'bjorn-prospectors', credits: 40, rep: 1 },
        { gang: 'resource-extraction', credits: 20 }
      ],
      summary: 'The two Ironhead companies shot at each other in the dark over this store in cycle one and neither of them knew who they were shooting at. Bjorn called for it properly this time and Resource Extraction LLC did not come down to argue, which is the second concession of the cycle and the first the company has ever made. The Blind Magazine is Bjorn\u2019s: a Bullet Den at the bottom of the Deadfall, fifteen a cycle or an Ammo-Jack at thirty off, and a point of reputation for taking it. It is also the first cell of the deep that anybody owns. Every other holding down there has been walked, fought over and left; this one has a name on it. The company took twenty credits for the loss, which is the going rate for standing down and rather less than the Bullet Den pays a year.' },

    { id: 'b13-long-odds',
      date: '2026-12-03',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-08',
      participants: ['resource-extraction', 'mycelium'],
      winner: 'mycelium',
      played: true,
      rewards: [
        { gang: 'mycelium', primary: 40, credits: 15, rep: 2, xp: 15, takedowns: 1, outOfAction: 4,
          gear: [{ piece: 'voidshell-harness' }],
          notes: 'Forty for the mission and a point of reputation for holding the floor, then fifteen and a second point for the thing they were standing on: a gambling den nobody had on a map. The harness came out of the same room.',
          fighters: [
            { fighter: 'Slippery Jack', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for seriously injuring one of theirs',
              outOfAction: true, injury: 'Critical injury', note: 'Needs a doctor.' },
            { fighter: 'Destroying Angel', xp: 4, takedowns: 1, objective: true,
              xpFor: 'Turning up, an objective, and two for putting one of theirs out of action' },
            { fighter: 'Death Cap', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              note: 'Set alight twice and seriously injured by it twice, and got up both times.' },
            { fighter: 'Puffball', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              outOfAction: true, injury: 'Hand Injury (-1 Weapon Skill)', note: 'Into recovery.' },
            { fighter: 'Reishi', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for getting somebody back on their feet',
              outOfAction: true, injury: 'Hobbled (-1 Movement)', note: 'Into recovery.' },
            { fighter: 'Ergot', xp: 1, xpFor: 'Turning up',
              outOfAction: true, note: 'Out cold, and came up with nothing lasting.' }
          ] },
        /* Filed two days after the Section's side. The three kills are
           Slippery Jack, Puffball and Reishi; Ergot went
           down as well and the company do not count the beast, which is
           why their takedowns read one short of what the Section lost. */
        { gang: 'resource-extraction', primary: 30, sidejob: 20, xp: 19, takedowns: 3, outOfAction: 1,
          notes: 'Thirty for the loss and twenty for the implanting, which the company finished on the floor of a gambling den while losing the room. Three of the Section went down to them and the beast with them, and it still was not enough: they walked out of the shaft between their own two holdings with nothing but the fifty and a Prospect in critical condition.',
          fighters: [
            { fighter: 'Nate', xp: 8,
              xpFor: 'Turning up, two for seriously injuring theirs twice, and four for putting two of them out of action',
              takedowns: 2,
              note: 'Held three of the Section off on his own with a hand flamer for three turns, went down doing it, and came back up on rapid healing. Eight experience in one fight, one short of the most anybody in the Reach had taken off a single game at that point, and it was his first.' },
            { fighter: 'Bob', xp: 5, takedowns: 1,
              tookOut: ['Slippery Jack'],
              xpFor: 'Turning up, two for putting the Section\u2019s leader out of action, and one for seriously injuring somebody else',
              note: 'Put Slippery Jack on the floor, and Slippery Jack has not got up since.' },
            { fighter: 'Daedra', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for seriously injuring one of theirs' },
            { fighter: 'Norn', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              outOfAction: true, injury: 'Critical injury',
              note: 'In critical condition. Without a doctor before the cycle turns, the company lose him \u2014 the same position Mycelium Section are in with their leader, out of the same room.' },
            { fighter: 'Helga', xp: 1, xpFor: 'Turning up' }
          ] }
      ],
      summary: 'Resource Extraction LLC walked into the shaft between their own two holdings and Mycelium Section were waiting at the bottom of it. The Section won and came out of it in pieces: four of the six went down, Slippery Jack is on a slab with a critical injury and will not see cycle three without a doctor, Puffball has a hand that no longer does what it is told, and Reishi will not walk at speed again. Death Cap was set alight twice and got up twice. What they were standing on turned out to be a gambling den \u2014 the Long Odds \u2014 which is fifteen a cycle and a point of reputation to whoever ends up holding it, and a Voidshell Harness came out of a locker behind the wheel. The company did not come out of it clean either: Norn is in critical condition on the same terms as Slippery Jack, and Nate took eight experience off the fight, one short of what the Destroying Angel had off the Hollowbore and the most any Prospect has had out of one game. Nobody holds the ground.' }
,

    { id: 'b14-mess-shack',
      date: '2026-12-04',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-16',
      participants: ['bjorn-prospectors', 'precinct-22'],
      winner: 'precinct-22',
      played: true,
      rewards: [
        { gang: 'precinct-22', primary: 20, sidejob: 30, credits: 15, rep: 1, xp: 16, takedowns: 2, outOfAction: 0,
          notes: 'Twenty for the mission and thirty for the side job, which is the first time in this campaign a side job has paid better than the fight it was attached to. Fifteen more for putting the mess shack on the map, and a point of reputation for holding it.',
          fighters: [
            { fighter: 'Precinct Captain Uriel', xp: 4, takedowns: 1, objective: true,
              xpFor: 'Turning up, an objective, and two for putting one of theirs out of action' },
            { fighter: 'Sergeant Marvin Heemeyer', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for seriously injuring one of theirs' },
            { fighter: 'Sergeant Daniel "Backbreaker" Jones', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Azazel the Unbroken', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for seriously injuring one of theirs' },
            { fighter: 'Specialist Hazard', xp: 4, takedowns: 1, objective: true,
              xpFor: 'Turning up, an objective, and two for putting one of theirs out of action' }
          ] },
        { gang: 'bjorn-prospectors', credits: 10, xp: 7, takedowns: 0, outOfAction: 2,
          notes: 'Ten credits for the walk. The Prospectors have now gone down three tunnels and come back up from all three with somebody else holding the room.',
          fighters: [
            { fighter: 'The Iron Bowling Ball', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Okri Goldhands', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Dorin Fyrskyr', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              outOfAction: true, injury: 'Grievous wound',
              note: 'In recovery to the end of cycle two.' },
            { fighter: 'Kadri Cromson', xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Grievous wound',
              note: 'In recovery to the end of cycle two.' }
          ] }
      ],
      summary: 'Bjorn H.C.L.F filed on the hub of the deep \u2014 five charted tunnels meet at I-16, two of them ones the Prospectors had already walked \u2014 and Precinct 22 made the longest reach of the campaign to meet them there. The Enforcers held the room, which turned out to be a mess shack: long tables, a cold range, and stores somebody had kept stocked, worth fifteen a cycle to whoever ends up holding it. Fifty credits to Precinct 22 across the mission and a side job that paid more than the mission did, plus the fifteen for the find and a point of reputation; ten credits to the Prospectors for the walk. The two gangs had never met before today. Two of the four Prospectors were carried out with grievous wounds and are in recovery to the end of the cycle; nothing lasting came back on an Enforcer sheet. Nobody holds the ground.' }
,

    /* No game either way. The two of them were filed against each other in
       both directions and traded the rooms instead of playing for them. */
    { id: 'b15-writ-room',
      date: '2026-12-04',
      cycle: 2,
      scenario: 'Challenge settled',
      territory: 'i-03',
      participants: ['precinct-22', 'archeo-3'],
      winner: 'precinct-22',
      played: false,
      rewards: [
        { gang: 'precinct-22', credits: 60, rep: 1 },
        { gang: 'archeo-3', credits: 10 }
      ],
      summary: 'Precinct 22 called for the room they lost in cycle one and Archeo-Acquisitions Team 3 handed it back without a game. Half of a settlement agreed across a table: the Van Saar concede the Writ Room and the Enforcers concede Relumen the same day. The Writ Room is Precinct 22\u2019s \u2014 a Bounty Den at the end of the Theta Run, twenty-five a cycle, and the first ground in the deep the Enforcers have ever held. Sergeant Marvin Heemeyer killed a Van Saar champion in that room six weeks ago; nobody shot at anybody for it this time.' },

    { id: 'b16-relumen',
      date: '2026-12-04',
      cycle: 2,
      scenario: 'Challenge settled',
      territory: 'i-04',
      participants: ['archeo-3', 'precinct-22'],
      winner: 'archeo-3',
      played: false,
      rewards: [
        { gang: 'archeo-3', credits: 20, rep: 1 },
        { gang: 'precinct-22', credits: 20 }
      ],
      summary: 'The other half of the same settlement. Archeo-Acquisitions Team 3 filed on the generatorium they lit themselves and Precinct 22 stood out of it rather than send a patrol to the far end of the sector a second time in a cycle. Relumen is Team 3\u2019s \u2014 fifteen a cycle and a point of reputation standing, on a stack they fixed in cycle one and then had to fight Mycelium Section for. Each half paid out like the concession it was \u2014 sixty credits and a point of reputation to Precinct 22 for the Writ Room, twenty credits and a point of reputation to Team 3 for Relumen, and the going rate to whoever stood out of each \u2014 and Precinct 22 paid forty credits on top to get the deal signed. Two gangs swapped the ground they each already had a claim on, and the Enforcers came out of it forty credits lighter and holding the better room.' }
,

    /* Declined, and now settled on both sides: forty credits and a point
       of reputation to the company for the seam, ten to Bjorn H.C.L.F for
       standing out of it. */
    { id: 'b17-hollowbore',
      date: '2026-12-04',
      cycle: 2,
      scenario: 'Challenge declined',
      territory: 'i-07',
      participants: ['resource-extraction', 'bjorn-prospectors'],
      winner: 'resource-extraction',
      played: false,
      rewards: [
        { gang: 'resource-extraction', rep: 1, credits: 40,
          notes: 'Forty credits for a seam taken without a shot fired, which is twice what Bjorn H.C.L.F were paid for standing out of it and twice what the company took for standing out of the Blind Magazine the week before. The Reach pays better for the handshake than for the concession.' },
        { gang: 'bjorn-prospectors', credits: 10,
          notes: 'Ten credits for conceding the seam, which is what the Reach pays a gang that stands out of a call rather than come down and answer it. It is the whole of what Bjorn H.C.L.F got out of ground they lost the race to by a day in cycle one.' }
      ],
      summary: 'The third time the two Ironhead companies have been pointed at the same ground and the second in two cycles at the bottom of the same shaft, and this one did not get played either. Bjorn H.C.L.F declined, so Hollowbore is Resource Extraction LLC\u2019s: Mine Workings, twenty a cycle or two respirators out of the stores, on a seam Bjorn lost the race to by a day in cycle one and then gave up without coming down for it. It is the company\u2019s first ground in the deep, and it squares the ledger between them \u2014 Bjorn took the Blind Magazine when the company stood out of that one last week, and the company take the seam one wall over when Bjorn stand out of this. Bjorn H.C.L.F took ten credits for conceding, which is the going rate and the only thing they got off the seam. The company rolled forty for it, which is twice that, out of a fight neither of them turned up to.' }
,

    { id: 'b18-dust-quarter',
      date: '2026-12-04',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-15',
      participants: ['archeo-3', 'chymist-cult'],
      winner: 'archeo-3',
      played: true,
      rewards: [
        { gang: 'archeo-3', primary: 30, sidejob: 20, credits: 20, rep: 1, xp: 15, takedowns: 2, outOfAction: 0,
          gear: [{ piece: 'psychofamile-pheromones' }],
          notes: 'Thirty for the fight and a point of reputation for winning it, twenty for the side job, and twenty for putting a block of Old Ruins on the map. The ruins also gave up a vial of Psychofamile Pheromones, which is the second piece of archeotech Team 3 have pulled out of the deep and the first one-shot anybody in the Reach has found.',
          fighters: [
            { fighter: 'Krell "Crackles" Rache', xp: 5, takedowns: 1,
              tookOut: ['Carmine'],
              xpFor: 'Turning up, three for putting the Chem Mother out of action, and one for seriously injuring somebody else' },
            { fighter: 'Spydr 17', xp: 4,
              xpFor: 'Turning up, and seriously injuring one of theirs',
              note: 'Filed as four. The breakdown the Van Saar gave accounts for three of them.' },
            { fighter: 'Gristel "Skarper II" Kabel', xp: 3, takedowns: 1,
              xpFor: 'Turning up, and two for putting a ganger out of action' },
            { fighter: 'Skorgen "Fixer" Plasen', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring one of theirs' },
            { fighter: 'Kirsche "Deathwish" Pashkel', xp: 1, xpFor: 'Turning up',
              note: 'Spent most of the game being beaten on by an Escher champion and stayed on their feet for it.' }
          ] },
        { gang: 'chymist-cult', primary: 20, sidejob: 30, xp: 8, takedowns: 0, outOfAction: 3,
          notes: 'Twenty for the loss and thirty for the side job, which the Cult finished while losing the ruins. Three of the five went down and one of those did not come back on her own: Marie was carried off by the Van Saar and bought back for ten credits.',
          fighters: [
            { fighter: 'Marie', xp: 3,
              xpFor: 'Turning up, one for an assist and one for mentoring',
              outOfAction: true, injury: 'Captured',
              note: 'Taken off the board by Team 3 when the Cult fled and ransomed back for ten credits. Out until cycle three.' },
            { fighter: 'Jean', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring one of theirs',
              note: 'Got off the ruins on her own feet.' },
            { fighter: 'Carmine', xp: 1, xpFor: 'Turning up',
              outOfAction: true,
              note: 'Put down by Krell \u201cCrackles\u201d Rache and out cold for it, and came up with nothing lasting.' },
            { fighter: 'Kizzmekia', xp: 1, xpFor: 'Turning up',
              note: 'Got off the ruins on her own feet.' },
            { fighter: 'Paracelsis', xp: 1, xpFor: 'Turning up',
              outOfAction: true,
              note: 'Out cold, with nothing lasting on it. Her first game.' }
          ] }
      ],
      summary: 'Archeo-Acquisitions Team 3 filed on the one square of the deep that touches both rooms they already had a claim on, and Sola Dosis went down to meet them. The Van Saar held the ruins. Krell \u201cCrackles\u201d Rache put the Chem Mother out of action, Gristel \u201cSkarper II\u201d Kabel put a ganger down, and when the Cult fled the Team carried Marie off with them \u2014 the first capture of the campaign, bought back for ten credits and out until cycle three. Three of the five Escher went down and none of them came up with anything lasting. Ninety credits and a point of reputation to Team 3 across the fight, the side job and the find, which was a block of Old Ruins worth twenty a cycle; fifty to the Cult for the loss and a side job they finished anyway. A vial of Psychofamile Pheromones came out of the rubble. Nobody holds the ground.' }
,

    { id: 'b20-weeping-still',
      date: '2026-12-09',
      cycle: 2,
      scenario: 'Challenge',
      territory: 'weeping-still',
      participants: ['resource-extraction', 'chymist-cult'],
      winner: 'resource-extraction',
      played: true,
      rewards: [
        /* Both sides now. Sola Dosis filed on the night; Resource
           Extraction LLC sent the point of reputation first and the
           rest of it on the eleventh. */
        { gang: 'resource-extraction', primary: 50, sidejob: 10, rep: 1, xp: 29,
          takedowns: 5, outOfAction: 1,
          notes: 'Fifty for the win, ten for the side job and the point of reputation that came through on its own, and then the experience: twenty-nine across seven fighters, which is more than any gang in the Reach has taken off a single game. Eleven of it went to a Brute. The company carried five Escher off the condensers and lost one body of their own to it \u2014 Helga, who went down to Claire\u2019s decision and came up with a critical injury on the sheet.',
          fighters: [
            { fighter: 'Bob', xp: 11, objective: true, takedowns: 2,
              tookOut: ['Carmine'],
              xpFor: 'Turning up, an objective, four for seriously injuring theirs, three for putting their leader out of action, and two for another',
              note: 'Eleven experience out of one fight, which beats the Destroying Angel\u2019s nine at the Hollowbore and is the most anybody in the Reach has taken off a floor. The Vartijan Exo-Driller put the Chem Mother down \u2014 Carmine has now been carried off three games running \u2014 and a second of them after her. A Brute with no skills and no advances did more on the condensers than either of the champions standing next to it.' },
            { fighter: 'Nate', xp: 4, objective: true, takedowns: 1,
              xpFor: 'Turning up, an objective, and two for putting one of theirs out of action',
              note: 'Six injury dice at once and he got up from all of them. The Prospect who held three of Mycelium Section off with a hand flamer at the Long Odds has now been shot at harder than anybody in the campaign and has still never been carried off a floor. Four experience and another one of theirs down.' },
            { fighter: 'Jack', xp: 4, takedowns: 1,
              xpFor: 'Turning up, and three for putting a champion out of action',
              note: 'The Ammo-Jack, who is a hanger-on and is not supposed to be the one doing this, put an Escher champion on the floor and took four experience off a game he was brought along to carry ammunition for.' },
            { fighter: 'Helga', xp: 3, takedowns: 1, outOfAction: true,
              injury: 'Critical injury',
              xpFor: 'Turning up, and two for putting one of theirs out of action',
              tookOut: ['Claire'],
              note: 'Charged Claire down across the condenser floor in the exo-rig and put the Gun Maiden out of action with it. Claire set off whatever she was still carrying on the way down and the Exo Master went out of action in the blast: a critical injury, and in recovery until somebody sees to it. The only body the company lost all night, and the only thing any Escher did to an Ironhead.' },
            { fighter: 'Alric', xp: 3,
              injury: 'In recovery',
              xpFor: 'Turning up, and two for seriously injuring theirs',
              note: 'Taken off the condensers by the Cult and did not stay taken: the Drill-Kyn got himself out and walked back to the company ground on his own, which is the first escape of the campaign and the second capture in two cycles. In recovery for it. Three experience and a Specialist who has now been worth having twice.' },
            { fighter: 'Karl', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring one of theirs',
              note: 'The Charter Master seriously injured one of theirs and was otherwise the quietest fighter the company fielded, which on a floor where a Brute took eleven is no complaint.' },
            { fighter: 'Daedra', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' }
          ] },
        { gang: 'chymist-cult', primary: 20, sidejob: 30, xp: 19, takedowns: 1, outOfAction: 5,
          notes: 'Twenty for the loss and thirty for the side job, which is fifty credits out of a fight they did not win. The experience is the real figure: nineteen across seven fighters, the most Sola Dosis have taken off any game, and they paid for it — five of the seven were carried off and two of them will not get the toughness back.',
          fighters: [
            { fighter: 'Curie', xp: 5, objective: true,
              xpFor: 'Turning up, an objective, and three assists',
              note: 'Walked off the condensers without a mark on her and with more experience than anybody on either side. A Chem Wytch who was worth nineteen at the start of the campaign is the best thing the Cult put on the board.' },
            { fighter: 'Rosalyn', xp: 4, objective: true, outOfAction: true,
              injury: 'Enfeebled (-1 Toughness)',
              xpFor: 'Turning up, an objective, and two for seriously injuring two of theirs',
              note: 'The Death Maiden came off the Last Round a point tougher than the Blade Maiden who went into it, and the Weeping Still has taken that point straight back off her. She put two Squats down hard before it happened.' },
            { fighter: 'Claire', xp: 3, takedowns: 1, outOfAction: true,
              tookOut: ['Helga'],
              xpFor: 'Turning up, and two for putting a champion out of action',
              note: 'Helga came at her across the condenser floor in the exo-rig and Claire did not get out of the way. She went down to the charge, and on the way down she took whatever she was carrying and went up with it — the Exo Master came out of the blast seriously hurt. Out cold afterwards with nothing lasting on it, which is the cheapest anybody has got off a decision like that. The only fighter in Escher colours to put an Ironhead on the floor, and a champion at that.' },
            { fighter: 'Jean', xp: 2, outOfAction: true, injury: 'Horrid Scars',
              xpFor: 'Turning up, and one for seriously injuring one of theirs',
              note: 'Carried off and left marked for it. The Clan Chymist who raised Rosalyn out of the Last Round is Fearsome now, which is the second set of horrid scars in the Reach this cycle — Destroying Angel took the first.' },
            { fighter: 'Paracelsis', xp: 2, objective: true, outOfAction: true,
              injury: 'Grievous wound',
              xpFor: 'Turning up, and an objective',
              note: 'Grievous, and in recovery until somebody sees to the wound. Her second game and her second time carried off.' },
            { fighter: 'Carmine', xp: 1, outOfAction: true,
              injury: 'Enfeebled (-1 Toughness)',
              xpFor: 'Turning up',
              note: 'The Chem Mother has now been carried off two games running, and this one cost her a point of toughness she does not get back. Out cold in the Dust Quarter was luck; the Weeping Still was not.' },
            { fighter: 'Caterina', xp: 2,
              xpFor: 'A point from each of two mentors',
              note: 'Came off the condensers unhurt and better at the job than she went on. Both of the Cult\u2019s Mentors were working on her — Carmine and Jean, who were between them carried off the floor and left Fearsome for it — and that is a point apiece.' }
          ] }
      ],
      summary: 'The first call of the cycle that was not underground, and the only one of the two gangs’ four fights apiece that either of them could reach on foot. The Weeping Still sits between Quarantine’s End and the Brass Stair, and both of them wanted the condensers: Sola Dosis had the better claim on paper, two stills already and a trade in medicine, and Resource Extraction LLC had the shorter walk. The walk won, and the ground changed hands with it: the condensers are the company’s, which is the first thing above ground anybody has taken off a played game this cycle rather than off a concession. It also leaves Sola Dosis the only gang in the Reach to have gone into four fights and come out of all of them with nothing but credits. What the Cult will tell it by is Claire: charged down by Helga in the exo-rig, going out of action, and taking the Exo Master with her on the way by setting off whatever she had left \u2014 the Exo Master went out of action in the blast and has a critical injury on the sheet for it, which is the only body the company lost. Resource Extraction LLC filed the rest of their night on the eleventh and it is the heaviest sheet anybody has turned in: fifty for the win, ten for the side job and twenty-nine experience across seven fighters, eleven of it to a Brute. Bob put the Chem Mother down and one more after her, Jack took an Escher champion off the floor, and Alric was carried off by the Cult and got himself back out again, which is the first escape of the campaign. Nate stood up from six injury dice at once.' },
    { id: 'b19-powder-room',
      date: '2026-12-05',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-13',
      participants: ['mycelium', 'sumptown'],
      winner: 'mycelium',
      played: true,
      rewards: [
        /* Both sides, filed four days apart: the Mycelium player's note
           on the night, Sumptown Industries' on the tenth. */
        { gang: 'mycelium', primary: 50, credits: 15, rep: 1, xp: 14, takedowns: 1, outOfAction: 2,
          gear: [{ piece: 'witchseed' }],
          notes: 'Fifty for the mission and a point of reputation for holding the room, then fifteen for putting a Bullet Den on the map. The Witchseed came out of the same racks \u2014 the second piece of archeotech the Section have pulled out of the deep in three days, and the one nobody in the Reach wanted to be the gang to find.',
          fighters: [
            { fighter: 'Fly Agaric', xp: 6, takedowns: 1, objective: true,
              tookOut: ['SlugHead Krell'],
              xpFor: 'Turning up, an objective, two for putting one of theirs out of action, one for seriously injuring another, and one apiece for two recovery tests she helped with',
              note: 'The fighter she put out of action was SlugHead Krell, and he did not get up: the roll that followed came up sixty-six and the lead slug in his head went off. The first death Mycelium Section have caused, and the Phantom is the one who caused it.' },
            { fighter: 'Death Cap', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Amanita', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Galerina', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Destroying Angel', xp: 1, xpFor: 'Turning up',
              outOfAction: true, injury: 'Horrid Scars',
              note: 'Went at Drak on the floor of the Powder Room and lost the exchange: the Goliath turned aside most of what she swung and knocked her out cold. The scars left the Nacht-Ghul Fearsome, which is on the sheet now, and anybody who has to look at her gives her a wider berth for it.' },
            { fighter: 'Ergot', xp: 1, xpFor: 'Turning up',
              outOfAction: true,
              injury: 'Personal Enmity — Hatred (Drak)',
              note: 'Went down, came up with nothing lasting on it, and will not forget who put it there: Personal Enmity on the table and Hatred (Drak) on the sheet. The beast has now been carried off two floors running.' }
          ] },
        /* And Sumptown Industries', four days later. The loss roll, the
           side job Runt-biter did, and the fighter they did not bring
           home. */
        { gang: 'sumptown', primary: 30, sidejob: 30, xp: 14, takedowns: 2, outOfAction: 1,
          gear: [
            { item: 'Cleaver', note: 'Billy-fo-finger\u2019s, handed on once already and now back on the shelf. Nobody has ever written a price on it' },
            { item: 'Combat shotgun', value: 35 },
            { item: 'Dirtbike', value: 35 }
          ],
          notes: 'Thirty for the loss roll and thirty for the side job, which Runt-biter did: the evidence Precinct 22 planted down there came up out of the Powder Room in his hands and went to the Delaque. Fourteen experience across four fighters and eight of it to Drak. The company also came back one body short \u2014 SlugHead Krell went down and stayed down \u2014 and his cleaver, his combat shotgun and the only bike in Sumptown are back in the lockup, which is the whole of what the night paid them in kit.',
          fighters: [
            { fighter: 'Drak', xp: 8, objective: true, takedowns: 2,
              tookOut: ['Destroying Angel', 'Ergot'],
              xpFor: 'Turning up, an objective, one for seriously injuring a champion, three for putting a champion out of action, and two for the beast',
              note: 'Eight experience off one floor, which puts Drak level with Fly Agaric at the Last Round and with Nate at the Long Odds, and behind only the Destroying Angel\u2019s nine at the Hollowbore and Bob\u2019s eleven on the condensers. She is the fighter Drak put down here. Ergot went down with her and has had Hatred (Drak) on its card ever since.' },
            { fighter: 'Chain-tooth Dax', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Grub Knuckle', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              injury: 'Personal Enmity — Hatred (Fly Agaric)',
              note: 'Seriously injured and off the floor under his own power, and Personal Enmity on the table put Hatred (Fly Agaric) on his card for it. The Phantom killed the man next to him in the same room.' },
            { fighter: 'Runt-biter', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              note: 'The side job, and thirty credits of it: Precinct 22 planted the evidence in the deep in cycle one and Runt-biter is the one who found it again and handed it straight to the gang the Enforcers wanted it used on.' },
            { fighter: 'SlugHead Krell', xp: 0, outOfAction: true, died: true,
              note: 'Tried to get off the floor and did not. A one on the attempt, then sixty-six on what came after, and the lead slug in his head went off where he stood \u2014 dead on the spot, with nothing to carry to a doctor. The third death of the campaign, the second name Sumptown have lost in two cycles, and the first that Mycelium Section can claim.' }
          ] }
      ],
      summary: 'The first call in this campaign to reach past the first rank of the deep, and Mycelium Section made it with four fit bodies and a beast. I-13 touches nothing on the surface at all, so the Section went through the second rank to get to it and Sumptown Industries came down after them. The Section held the room. Fly Agaric took six experience out of it, two of those for a fighter she put out of action and two for dragging people back onto their feet. Drak put the Destroying Angel down and left her with Horrid Scars, which makes the Nacht-Ghul Fearsome, and Ergot went down a second floor running and came up hating him personally. What was in the room was ammunition \u2014 a Bullet Den, fifteen a cycle \u2014 and the Witchseed was in the racks with it. Nobody holds the ground. Sumptown Industries filed on the tenth and the other half of the night reads worse for them than the first: thirty for the loss, thirty for the side job \u2014 Runt-biter came up out of the Powder Room with the evidence Precinct 22 had planted down there and handed it to the Delaque \u2014 eight experience to Drak, and SlugHead Krell dead on the floor. He tried to get clear, the rolls went against him twice, and the lead slug in his head went off: the third death of the campaign, the first Mycelium Section have caused, and the second name off the Goliath sheet in two cycles. His cleaver, his combat shotgun and the only bike the company owned are back in the lockup.' },
    { id: 'b21-cog-market',
      cycle: 2,
      scenario: 'Challenge',
      territory: 'cog-market',
      participants: ['sumptown', 'bjorn-prospectors'],
      winner: 'sumptown',
      played: true,
      rewards: [
        { gang: 'sumptown', primary: 30, rep: 1, xp: 15,
          takedowns: 2,
          notes: 'Thirty credits for the win and the point of reputation with it. Fifteen experience across all seven who turned out, which is the first time the whole company has been on one sheet, and seven of it to Drak.',
          fighters: [
            { fighter: 'Drak', xp: 7, takedowns: 2,
              tookOut: ['Okri Goldhands'],
              xpFor: 'Turning up, one for seriously injuring Okri Goldhands, three for putting the champion out of action after it, and two for a second of them',
              note: 'Seven off the stalls a week after eight off the Powder Room. The eight is still the heaviest night any Sumptown fighter has had and this ties Grub Knuckle’s seven at the Rendering behind it, which means the two biggest hauls in the company’s record both belong to a leader who had one point of experience to his name before this cycle started. Fifteen of Drak’s sixteen has come in the last two games.' },
            { fighter: 'Chain-tooth Dax', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Dunny Smokestack', xp: 2, xpFor: 'Turning up, and one for a serious injury' },
            { fighter: 'Grub Knuckle', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Runt-biter', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Stubs Johnson', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Wally Sump-Sucker', xp: 2, xpFor: 'Turning up, and one for a serious injury',
              note: 'The first time Wally Sump-Sucker has appeared on a sheet with any experience next to the name.' }
          ] },
        { gang: 'bjorn-prospectors', credits: 10, xp: 7, takedowns: 0, outOfAction: 5,
          notes: 'Seven experience, one apiece, and not another point on the sheet: the whole company turned out and none of them laid a hand on a Goliath. Five of the seven were carried off the stalls. Sumptown Industries claimed two of those and nobody claimed the other three, which is three Squats left seriously injured on a floor they had already lost.',
          audit: 'Bjorn H.C.L.F have filed experience and casualties for this one. The credits have not come through.',
          fighters: [
            { fighter: 'Okri Goldhands', xp: 1, outOfAction: true,
              injury: 'Critical injury',
              xpFor: 'Turning up',
              note: 'Seriously injured by Drak and then put out by him in the same breath, and what it left was a critical injury: the Drill Master needs a doctor. The champion has not been on a sheet since.' },
            { fighter: 'Alaric Drenger', xp: 1, outOfAction: true,
              injury: 'Head Injury (-1 Leadership)',
              xpFor: 'Turning up',
              note: 'Carried off and into recovery with a head injury on him. He was back on the floor at I-18 a week later and he is the one who came out of the panelling with the Obscuroptikon, a point of leadership short.' },
            { fighter: 'Sven Silverhorn', xp: 1, outOfAction: true,
              injury: 'Eye Injury (-1 Ballistic Skill)',
              xpFor: 'Turning up',
              note: 'An eye gone and a point of ballistic skill with it. The Medic was shooting worse at I-18 and finished one of the Cult there anyway.' },
            { fighter: 'Kadri Cromson', xp: 1, outOfAction: true,
              xpFor: 'Turning up',
              note: 'Out cold on the stalls and nothing lasting out of it — the second floor she had been carried off in a cycle, and the second she walked away from. Filed as recovery at first on the arbitrator’s read of the Five Ways Mess; her own player has the right of it.' },
            { fighter: 'Vikram Azril', xp: 1, outOfAction: true,
              xpFor: 'Turning up',
              note: 'Out cold, and came up with nothing lasting.' },
            { fighter: 'Dorin Fyrskyr', xp: 1, xpFor: 'Turning up' },
            { fighter: 'The Iron Bowling Ball', xp: 1, xpFor: 'Turning up',
              note: 'One of two who came off the stalls standing. A week later the Exo-Driller put three of Sola Dosis on the floor of I-18 on its own.' }
          ] }
      ],
      summary: 'Sumptown Industries filed on ground they do not touch for the second time in two cycles and won it on the second try. The Cog Market is a Tech Bazaar, fifteen a cycle, and it is four territories west of everything the company owns \u2014 every holding they have is at the far end of the sector by the Brood Vats. What does open onto the stalls is Bjorn\u2019s Cinder Yard, so the Prospectors answered, and the Prospectors lost. It is the first thing Sumptown Industries have taken off a played game since the Harvest Yard in cycle one, it comes a week after they left SlugHead Krell dead on the floor of the Powder Room, and it is the only holding in the Reach that touches nothing else its owner has. Thirty credits and a point of reputation came with it, and fifteen experience across all seven Goliaths, which is the first time the whole company has been on one sheet. Seven of that went to Drak, who seriously injured Okri Goldhands and then put the champion out of action, and put a second Squat out after him — eight off the Powder Room one week and seven off the stalls the next, from a leader who had a single point of experience to his name when the cycle opened. It was worse for Bjorn H.C.L.F than it looked. The whole company turned out and not one of them touched a Goliath. Five of the seven were carried off \u2014 Okri Goldhands with a critical injury that needs a doctor, Sven Silverhorn an eye and a point of ballistic skill, Alaric Drenger a head injury and a point of leadership, Kadri Cromson out cold for the second time this cycle, and Vikram Azril out cold with nothing lasting. Only Dorin Fyrskyr and the Iron Bowling Ball came off the stalls standing. Sumptown Industries claimed two of the five and nobody claimed the other three, which is three Squats left seriously injured on ground they had already lost.' },
    { id: 'b22-undercroft',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-02',
      participants: ['precinct-22', 'resource-extraction'],
      winner: 'resource-extraction',
      played: true,
      rewards: [
        { gang: 'resource-extraction', primary: 50, credits: 20, rep: 1, xp: 11,
          gear: [{ piece: 'archaeotoaster' }],
          takedowns: 1, outOfAction: 1,
          notes: 'Fifty for the job, a point of reputation for the win, and twenty for putting a block of Old Ruins on the map. What came up out of the rubble with it was the Archaeotoaster, which does nothing whatsoever and pays its holder a standing point of reputation for having one, so the night was worth two points of name to the company and seventy credits. Eleven experience across the five who went down, six of it to a Brute. Nate went down to choke gas and the side job went down with him.',
          audit: 'The player filed this as a battle at the Dust Quarter. The Dust Quarter is I-15 and this was I-02, the Undercroft; everything else on the sheet — fifty for the win, the point of reputation, the Old Ruins survey, the toaster and Nate on the floor — matches this game and no other.',
          fighters: [
            { fighter: 'Bob', xp: 6, takedowns: 1,
              tookOut: ['Precinct Captain Uriel'],
              xpFor: 'Turning up, one for each of two serious injuries, and three for putting the Captain out of action',
              note: 'Six off the Undercroft a week after eleven off the condensers, which is seventeen experience out of two games from a Brute with no skills and no advances on it. The Vartijan Exo-Driller put two Enforcers down hurt and then took Lady Haera’s own appointment off the floor — the second leader the machine has carried out in a week, after the Chem Mother at the Weeping Still.' },
            { fighter: 'Daedra', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring one of theirs',
              note: 'The Drill Master has yet to take anybody off a floor in this campaign and put one of the Enforcers down hard enough to count instead.' },
            { fighter: 'Nate', xp: 1, outOfAction: true,
              injury: 'Grievous wound',
              xpFor: 'Turning up',
              note: 'The first time anybody in the Reach has put Nate on the floor. He held three of Mycelium Section off on his own with a hand flamer at the Long Odds and stood up from six injury dice at once on the condensers; a gas cloud under a collapsed hab did what none of that could. Grievous, and in recovery with the company’s sixth fight of the cycle still to come.' },
            { fighter: 'Karl', xp: 1,
              xpFor: 'Turning up',
              note: 'The quietest thing the company fielded for the second game running, which on a floor where the Brute took six is not a complaint anybody is making.' },
            { fighter: 'Jack', xp: 1,
              xpFor: 'Turning up',
              note: 'The Ammo-Jack put an Escher champion on the floor at the Weeping Still. Under the precinct house he carried ammunition and nothing else.' }
          ] },
        { gang: 'precinct-22', primary: 20, xp: 7,
          takedowns: 1, outOfAction: 1,
          notes: 'Twenty credits for the loss and seven experience across the five who were on the sheet. The Captain was carried out of it.',
          fighters: [
            { fighter: 'Precinct Captain Uriel', xp: 1, outOfAction: true, injury: 'In recovery',
              xpFor: 'Turning up',
              note: 'Carried off the floor of the Undercroft and into recovery, which means Lady Haera’s own appointment spends the downtime recovering and does nothing else with it. One flight of stairs under his own precinct house.' },
            { fighter: 'Sergeant Daniel \"Backbreaker\" Jones', xp: 1,
              xpFor: 'Turning up',
              note: 'Filed at two for a while, with a point credited off an out of action. The Precinct took exactly one body out of the Undercroft and it was Heemeyer who took it, so there was no second out of action for the Sergeant to have a point off. The player had him at one all along.' },
            { fighter: 'Sergeant Marvin Heemeyer', xp: 3, takedowns: 1,
              tookOut: ['Nate'],
              xpFor: 'Turning up, and two for putting Nate out of action',
              note: 'Choke gas out of the Subjugator launcher, under a collapsed hab, on the Prospect who walked off the Weeping Still having survived six injury dice at once. Nate went down to a gas cloud.' },
            { fighter: 'Azazel the Unbroken', xp: 1, xpFor: 'Turning up',
              note: 'Ran.' },
            { fighter: 'Specialist Hazard', xp: 1, xpFor: 'Turning up',
              note: 'Did not hit anything all night.' }
          ] }
      ],
      summary: 'Precinct 22 walked their own call down into I-02 and Resource Extraction LLC came down after them and held it. The Enforcers have now been into the deep three times this cycle and have come out of it with the Writ Room and nothing else; this one was their own choosing and the company took the floor off them. For Resource Extraction LLC it is the fifth fight of the cycle and the second they have won in a week, after the Weeping Still \u2014 and they have a sixth still to come, the call they filed on Mycelium Section for the Long Odds. What they found is a collapsed block of old habs, Old Ruins worth twenty a cycle, and the joke of it is where: four of the six tunnels out of I-02 come up inside the Enforcers\u2019 own block, the precinct house among them. It is the only charted cell in the deep that opens straight into somebody\u2019s stronghold, Precinct 22 went down one flight of their own stairs to reach it, and they still did not come up holding it. The company came out of it with seventy credits, a point of reputation, and the Archaeotoaster \u2014 a working bread-toasting machine out of the Dark Age of Technology that does nothing of any value and pays a standing point of reputation to whoever owns one, which is the second piece of archeotech in the Reach worth more as a thing to have than a thing to use. Captain Uriel was carried off the floor and into recovery, and Sergeant Heemeyer put Nate out of action with choke gas out of the Subjugator launcher — the Prospect who walked off the Weeping Still having survived six injury dice at once went down to a gas cloud under a collapsed hab, and the side job went with him. The company turned in eleven experience across the five they brought, and six of it went to Bob again: two Enforcers down seriously hurt and then the Captain off the floor, which is seventeen experience out of two games from a Brute that started the cycle with no advances on it and has now carried out the leader of one gang and the captain of another in the space of a week. Three of the eight stayed home, all three of them hurt — Helga and Norn in critical condition and Alric still in recovery from getting himself out of an Escher sack. Nobody holds the ground.' },
    { id: 'b23-i-18',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-18',
      participants: ['chymist-cult', 'bjorn-prospectors'],
      winner: 'bjorn-prospectors',
      played: true,
      rewards: [
        { gang: 'bjorn-prospectors', primary: 50, sidejob: 10, credits: 20, rep: 1, xp: 11,
          takedowns: 2, outOfAction: 1, gear: [{ piece: 'obscuroptikon' }],
          notes: 'Fifty for the win, ten for the side job and twenty off the ground itself, which is eighty credits and the best night anybody has had in the deep this cycle. Eleven experience across five. Two of the three Escher carried off the floor have a name against them and the third does not \u2014 nobody claimed her, which happens when a fighter is left seriously injured and does not come up again.',
          fighters: [
            { fighter: 'The Iron Bowling Ball', xp: 5, takedowns: 1,
              xpFor: 'Turning up, one for each of two serious injuries, and two for putting a fighter out of action',
              note: 'Five off one game, which is the most the Exo-Driller has ever taken and the second time the Brute has been the best thing Bjorn H.C.L.F put on a floor. Three Escher down to one machine.' },
            { fighter: 'Sven Silverhorn', xp: 3, takedowns: 1,
              xpFor: 'Turning up, and two for a coup de grace',
              note: 'The Medic finished one of the Cult where she lay. Sola Dosis went to I-18 with five and came home with three of them in recovery.' },
            { fighter: 'Bjorn Ironbeard', xp: 1, outOfAction: true,
              xpFor: 'Turning up',
              note: 'Out cold. The Charter Master took a serious injury off Jean and then went down to her, which is the second time in the campaign anybody has put him on the floor and the first since Hollowbore. His gang won the ground over the top of him.' },
            { fighter: 'Vikram Azril', xp: 1,
              xpFor: 'Turning up' },
            { fighter: 'Alaric Drenger', xp: 1,
              xpFor: 'Turning up',
              note: 'The Digger is the one who went into the fallen panelling and came out with the Obscuroptikon. A Prospect on his way to a sheet of his own, holding the fourth piece of archeotech to come up out of the deep.' }
          ] },
        { gang: 'chymist-cult', primary: 30, sidejob: 10, xp: 18,
          takedowns: 1, outOfAction: 3,
          notes: 'Thirty for the loss and ten for the side job, and eighteen experience across five — which is a strange sheet for a gang that lost. Three of the five were carried off on a grievous wound and all three came off the same number on the table. The one who was not hurt had the best night anybody in Escher colours has had.',
          fighters: [
            { fighter: 'Jean', xp: 10, objective: true, takedowns: 1,
              tookOut: ['Bjorn Ironbeard'],
              xpFor: 'Turning up, an objective, three for seriously injuring three of theirs, two for seriously injuring Bjorn Ironbeard, and three for putting the Charter Master out of action after it',
              note: 'Ten off one night and not a mark on her, which is the second-best game anybody in the Reach has had and behind only Bob’s eleven on the condensers. The Clan Chymist put four Squats down seriously hurt and then finished the Charter Master, which makes her the second fighter in the Reach to put Bjorn Ironbeard on the floor. She has been carried off two of her three previous games and come away from them with a hand she cannot use properly and a face that frightens people; this time she walked off it.' },
            { fighter: 'Curie', xp: 2, objective: true, outOfAction: true,
              injury: 'Grievous wound',
              xpFor: 'Turning up, and an objective',
              note: 'Three games unhurt, including the Weeping Still where five of seven went down around her, and I-18 is where it caught up with the Chem Wytch. Grievous, and in recovery until somebody sees to it.' },
            { fighter: 'Kizzmekia', xp: 1,
              outOfAction: true, injury: 'Grievous wound',
              xpFor: 'Turning up',
              note: 'A point for turning up and a grievous wound for the trouble. The Blade Maiden has now been carried off two of her four.' },

            { fighter: 'Caterina', xp: 3, objective: true,
              outOfAction: true, injury: 'Grievous wound',
              xpFor: 'Turning up, an objective, and a point from a mentor',
              note: 'Her second game and the first that hurt. The mentor point is Jean’s, who was the only Mentor on the floor and who had the night of her life ten feet away while the Prospect was being carried off it.' },
            { fighter: 'Claire', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring one of theirs',
              note: 'The Gun Maiden came off I-18 unhurt, which after the condensers is twice in a row she has been in the thick of it and twice in a row she has walked.' }
          ] }
      ],
      summary: 'Sola Dosis went down to I-18 on their own call and Bjorn H.C.L.F met them there and won. It is the fifth fight of the cycle for the Cult, which is more than anybody in the Reach has been in, and the fifth of five they have come out of without taking any ground: four fights for credits only before this and now a fifth. They have lost the Weeping Still, the Black Ledger and the Dust Quarter in the same cycle and been carried off a floor in numbers every time. For Bjorn H.C.L.F it is the second floor they have held in the deep after the Blind Magazine, and it comes the same week they lost the Cog Market to a gang that does not live anywhere near it. A point of reputation came with the floor. It was a strange night for a gang that lost. Three of the five Sola Dosis took down were carried off on a grievous wound — Curie, Kizzmekia and Caterina, all three on the same number off the injury table. The night belonged to Jean. The Clan Chymist put four Squats down seriously hurt and then put Bjorn Ironbeard out of action after seriously injuring him first, which is ten experience off one game, the second-best night anybody in the Reach has had and behind only Bob on the condensers, and she came off the floor without a scratch. Only one other fighter in the Reach has ever had the Charter Master on his back. The discovery roll has come in and I-18 is a collapsed dome, charted now as the Fallen Dome, and what Bjorn H.C.L.F came up with out of the rubble is the Obscuroptikon \u2014 a field that shows a shooter a corridor that is not there, and a fighter who walked out of it an hour ago. It is the fourth piece of archeotech to come up out of the deep and the second the Squats hold, after the Witchseed they took off Mycelium Section in ransom. The Iron Bowling Ball put two Escher down seriously hurt and a third out of action on its own, and Sven Silverhorn finished one of the Cult where she lay. The Charter Master himself went down to Jean and his gang won the ground over the top of him. The Digger, Alaric Drenger, is the one who went into the panelling and came out with the Obscuroptikon. Three of Sola Dosis were carried off and the Squats can only account for two of them. The third was left seriously injured on the floor and did not come up again.' },

    /* The first time in this campaign anybody has gone back for ground
       they already won once and walked away from, and the first time a
       gang has held the same floor twice. */
    { id: 'b24-long-odds',
      cycle: 2,
      scenario: 'Challenge',
      territory: 'i-08',
      participants: ['resource-extraction', 'mycelium'],
      winner: 'mycelium',
      played: true,
      rewards: [
        { gang: 'mycelium', primary: 50, sidejob: 10, rep: 1, xp: 10,
          takedowns: 0, outOfAction: 1,
          notes: 'Fifty for the job, ten for the side job and a point of reputation for the win. Ten experience across six, which is the quietest sheet the Section have turned in all cycle and the one that finally bought them the ground. Three of the six stood on objectives, nobody put an Ironhead out of action, and the only body that went down was a Prospect.',
          fighters: [
            { fighter: 'Death Cap', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for seriously injuring one of theirs',
              note: 'The Psy-Gheist was set alight twice on this floor the first time the Section stood on it and got up from both. Back on the same boards and the best of the six, with a Squat down hurt to show for it.' },
            { fighter: 'Destroying Angel', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              note: 'A quiet night from the Nacht-Ghul, who put a Squat out of action the last time the Section were in this room and has been Fearsome since Drak marked her in the Powder Room.' },
            { fighter: 'Fly Agaric', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Amanita', xp: 1, outOfAction: true,
              injury: 'Eternal Enmity — Hatred (Ironhead Squats)',
              xpFor: 'Turning up',
              note: 'The Prospect who bottled out and ran at Relumen in cycle one, with nothing on her, is the only Mycelium body on this floor and she has come off it hating the whole house. Eternal Enmity on the table, which is the one roll on it that hates a kind of gang rather than a gang, and the Hatred it leaves is not of one Squat in particular: Hatred (Ironhead Squats) is both companies, and the Section have ground against both of them now.' },
            { fighter: 'Galerina', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Ergot', xp: 1, xpFor: 'Turning up',
              note: 'The wyrm has Hatred (Drak) on its card and spent the night in a room with no Goliaths in it.' }
          ] },
        /* Filed by the company well after the Section's half. The two
           sheets agree where it counts: Karl put Amanita down and that is
           the only takedown claimed in the game by anybody. Daedra went
           out cold on the way out of the room rather than to anything
           Mycelium did, which is why the Section still read no Squats
           taken out of action. */
        { gang: 'resource-extraction', primary: 20, xp: 9, takedowns: 1, outOfAction: 1,
          notes: 'Twenty for the loss and nothing else: the side job was spray paint on the walls of a gambling house the company had already decided to leave, and it failed. Nine experience across four, which is the thinnest sheet Resource Extraction LLC have filed all campaign, and the room was given up on a withdrawal rather than lost in a rout.',
          fighters: [
            { fighter: 'Karl', xp: 3, takedowns: 1,
              tookOut: ['Amanita'],
              xpFor: 'Turning up, and two for putting one of theirs out of action',
              note: 'The only Squat on either sheet with a body to his name, and the body was the Prospect who has hated the whole house ever since. Karl has been in this room twice now and come out of it without it twice.' },
            { fighter: 'Daedra', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring one of theirs',
              outOfAction: true,
              note: 'Hurt a Delaque, then went down getting clear once the call to pull out had been made. Out cold, and came up with nothing lasting. She stood on an objective in this room three weeks ago as well: the company have lost the Long Odds twice with Daedra on the floor of it.' },
            { fighter: 'Bob', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective',
              note: 'Put Slippery Jack on a slab in this room three weeks ago and did not lay a hand on anybody in it this time.' },
            { fighter: 'Jack', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' }
          ] }
      ],
      summary: 'Resource Extraction LLC called for the gambling house they found and could not keep, and Mycelium Section held it against them a second time. The first fight for this floor was the company\u2019s own expedition three weeks ago: the Section won it and paid for it, four of their six carried off — Slippery Jack onto a slab, Puffball with a hand that no longer closes, Reishi a step slower for good — and then walked out of the room without writing their name on it. That is the Section\u2019s habit, they did the same thing at Hollowbore in cycle one, and it is the whole of what gave the company an opening to call. It did not work twice. The three the Section left on this floor last time were the three who could not come back to it: the Long Odds took Slippery Jack, Puffball and Reishi out of the gang for the rest of the cycle and the six who went down were the six who were left. Ten experience between them, three of them on objectives, not one Squat put out of action — the quietest game anybody in Mycelium colours has played this cycle, and the one that got them the room. The only body was Amanita, and she is the Prospect who bottled out and ran at Relumen in cycle one without a mark on her; she came off this floor with Hatred (Ironhead Squats) on her card, which is both companies at once. The Long Odds is Mycelium Section\u2019s: a Gambling Den, fifteen a cycle and a standing point of reputation with it, and the fifth cell of the deep to carry anybody\u2019s name. It is also the loneliest holding on the board. Three of the six tunnels out of it come up in Resource Extraction LLC ground — the Brass Stair, the Scrap Shoals and Hollowbore, which the company took off Bjorn one wall over — and everything Mycelium Section own is at the far end of the sector. They have taken a room in the middle of the company\u2019s half of the Reach and they are keeping it. The company filed late and filed thin: twenty credits for the loss, a side job that was paint on a wall and did not come off, nine experience between the four who walked out, and Daedra out cold on the way to the door. Karl is the only Squat on either sheet with a body to his name, and the body was Amanita.' },

    /* The last call of cycle two and the last ground on the board to be
       charted. Sumptown have now walked into two corpse farms in two
       cycles and come back up holding neither. */
    { id: 'b25-lower-yard',
      cycle: 2,
      scenario: 'Expedition',
      territory: 'i-14',
      participants: ['sumptown', 'archeo-3'],
      winner: 'archeo-3',
      played: true,
      rewards: [
        { gang: 'archeo-3', primary: 20, sidejob: 20, credits: 25, rep: 1, xp: 20,
          takedowns: 3, outOfAction: 0,
          notes: 'Twenty for the win, twenty for the side job and twenty-five off the ground itself, which is sixty-five credits and a point of reputation with it. Twenty experience across five, every one of them on an objective, three Goliaths off the floor and not a mark on a Van Saar. The search turned up nothing: whatever archeotech is in the Lower Yard is still in it.',
          fighters: [
            { fighter: 'Skorgen "Fixer" Plasen', xp: 3, objective: true,
              xpFor: 'Turning up, an objective, and one for seriously injuring one of theirs' },
            { fighter: 'Krell "Crackles" Rache', xp: 5, objective: true, takedowns: 1,
              tookOut: ['Chain-tooth Dax'],
              xpFor: 'Turning up, an objective, and three for putting a champion out of action',
              note: 'Took the Forge Boss on alone and put him down. Five off one night, which is the best game the Archeotek has had and the first time Team 3 have taken a champion off a floor.' },
            { fighter: 'Spydr 17', xp: 5, objective: true, takedowns: 1,
              tookOut: ['Grub Knuckle'],
              xpFor: 'Turning up, an objective, two for putting a fighter out of action, and one for seriously injuring another',
              note: 'The Arachni-Rig put a foot through Grub Knuckle and left him in a condition a doctor has to answer for, and hurt a second Goliath on the way past.' },
            { fighter: 'Gristel "Skarper II" Kabel', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Yurgen "Clamps" Holstien', xp: 5, objective: true, takedowns: 1,
              tookOut: ['Drak'],
              xpFor: 'Turning up, an objective, and three for putting a leader out of action',
              note: 'A Tek ganger with a gun stamped the Forge Tyrant into the floor of his own trade. Thirteen experience on the sheet before tonight and five more off one stamp.' }
          ] },
        { gang: 'sumptown', primary: 20, xp: 8,
          takedowns: 0, outOfAction: 3,
          notes: 'Twenty credits for the walk and eight experience across five, three of them on objectives. Three of the five were carried off and the Goliaths did not put a single Van Saar down. Drak came up better than he went down; Grub Knuckle came up needing a doctor to live.',
          fighters: [
            { fighter: 'Drak', xp: 2, objective: true,
              outOfAction: true, injury: 'Impressive Scars (+1 Leadership)',
              xpFor: 'Turning up, and an objective',
              note: 'Stamped flat by a Tek ganger and up again the better for it. Impressive Scars is the one line on the injury table that leaves a fighter worth more than it found him, and the Forge Tyrant leads on nine now.' },
            { fighter: 'Chain-tooth Dax', xp: 1,
              outOfAction: true, injury: 'Hobbled (-1 Movement)',
              xpFor: 'Turning up',
              note: 'Took Krell "Crackles" Rache on alone and lost. Hobbled and in recovery, and a step slower for good \u2014 which on a Goliath who moves four inches is a quarter of everything he had.' },
            { fighter: 'Dunny Smokestack', xp: 2, objective: true,
              xpFor: 'Turning up, and an objective' },
            { fighter: 'Grub Knuckle', xp: 2, objective: true,
              outOfAction: true, injury: 'Critical injury',
              xpFor: 'Turning up, and an objective',
              note: 'Stood on an objective and was then stepped on by the Arachni-Rig. Critical: he dies in the post-cycle unless a doctor gets to him first.' },
            { fighter: 'Runt-biter', xp: 1, xpFor: 'Turning up' }
          ] }
      ],
      summary: 'Sumptown Industries filed the last call of cycle two and Archeo-Acquisitions Team 3 closed the board on them. What is down at I-14 is a corpse farm \u2014 racks, vats and a nutrient line, the same trade the Goliaths run on the surface \u2014 and the route to it is the joke of the night: I-12 opens off the Harvest Yard and I-14 opens off I-12, so Sumptown walked down two flights from their own corpse farm into a second one and came back up holding neither. It is the second time they have done exactly this. In cycle one they filed on the Rendering, which is also a corpse farm and also in the deep, and the Chymist Cult held the floor; this time it was the Van Saar. Team 3 took the room without losing a fighter. Three Goliaths went down and not one Van Saar did, which is the second clean sweep Team 3 have turned in after Relumen in cycle one, and the sheet is twenty experience across five \u2014 the third-heaviest anybody has turned in, behind Resource Extraction on the condensers and Precinct 22 at Rustfall Row. All five stood on an objective. Krell "Crackles" Rache took Chain-tooth Dax in single combat and put the Forge Boss down; Spydr 17 put a foot through Grub Knuckle; Yurgen "Clamps" Holstien, a Tek ganger with a gun, stamped Drak into the floor. Sixty-five credits came back up with them \u2014 twenty for the win, twenty for the side job and twenty-five for the find \u2014 and a point of reputation. They searched and found no archeotech: whatever else is in the Lower Yard is still in it. The Goliaths took twenty credits, eight experience and three injuries. Drak is the strange one: stamped flat by a ganger and up again with Impressive Scars, the only result on that table that leaves a fighter worth more than it found him, so the Forge Tyrant leads on nine Leadership from here. Chain-tooth Dax is Hobbled and in recovery, down to three inches on a fighter who had four. Grub Knuckle is in a critical condition and will not see cycle three unless a doctor reaches him in the post-cycle. Nobody holds the ground: the expedition charted the Lower Yard, it did not claim it, and it goes on the map unheld at twenty-five a cycle to whoever eventually writes their name on it.' },

    { id: 'b26-rendering',
      cycle: 3,
      territory: 'i-05',
      participants: ['bjorn-prospectors', 'sumptown'],
      winner: 'bjorn-prospectors',
      played: true,
      rewards: [
        /* Sumptown filed first and filed in full. Paid in Kind pays ten a
           body for enemy models put out of action, and the Goliaths put two
           Squats on the floor, so the twenty checks out to the credit. The
           bodies the Prospectors lost are counted here and not named: the
           Goliath sheet does not say which two, and the Bjorn report is not
           in yet to say it for them. */
        { gang: 'sumptown', primary: 30, sidejob: 20, credits: 20, xp: 20,
          takedowns: 2, outOfAction: 2,
          notes: 'Seventy credits out of a game they lost, which is the best a losing sheet has read all campaign: thirty for the loss, twenty for the side job and twenty off Paid in Kind, which is the floor itself paying ten a body for the two Squats they put down. Nine Goliaths went down the tunnel, which is every name on the roster and the largest crew anybody in the Reach has fielded. Twenty experience across the nine, seven serious injuries handed out and two Prospectors carried off, and they still came back up without the farm.',
          fighters: [
            { fighter: 'Drak', xp: 1, xpFor: 'Turning up',
              note: 'A Forge Tyrant on nine Leadership who did nothing anybody wrote down. One experience is the quietest game of Drak’s campaign.' },
            { fighter: 'Chain-tooth Dax', xp: 3,
              xpFor: 'Turning up, and one apiece for two Squats seriously injured' },
            { fighter: 'Dunny Smokestack', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Grub Knuckle', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring a Squat',
              outOfAction: true, injury: 'Out Cold',
              note: 'Went down cold and came up with nothing on him, which for Grub Knuckle is the result of the campaign: he left the Lower Yard in a critical condition and needed a doctor to see cycle three at all.' },
            { fighter: 'Runt-biter', xp: 4, takedowns: 1,
              xpFor: 'Turning up, one for a serious injury, and two for putting a Squat out of action',
              note: 'The heaviest Goliath sheet of the night, and the second time Runt-biter has turned in the best game on a losing side.' },
            { fighter: 'Stubs Johnson', xp: 1, xpFor: 'Turning up' },
            { fighter: 'Wally Sump-Sucker', xp: 3, takedowns: 1,
              xpFor: 'Turning up, and two for putting a Squat out of action',
              note: 'A hundred-and-five-credit Bruiser with thirteen experience to his name put a Prospector on the floor.' },
            { fighter: 'Krang the Iron Dome', xp: 3,
              xpFor: 'Turning up, and one apiece for two Squats seriously injured',
              outOfAction: true, injury: 'Personal Enmity — Hatred (Alaric Drenger)',
              note: 'Hurt two Squats, was carried off by them, and came up with nothing broken and somebody to blame. Hatred (Alaric Drenger) is on the card for good, which makes a Goliath on a dirt bike the permanent enemy of a Digger with one experience to his name. Roll 14, Personal Enmity, which names the model that did it — the third of those in the Reach, after Ergot on Drak and Grub Knuckle on Fly Agaric.' },
            { fighter: 'Mungo Meat-Fist', xp: 2,
              xpFor: 'Turning up, and one for seriously injuring a Squat' }
          ] },

        /* The Bjorn report is not in. What is on this record is the one
           thing the result settles on its own: a win is a point of
           reputation, and the Prospectors won. Their credits, their
           experience, their injuries and what Paid in Kind owes them for
           the two Goliaths go on here when the sheet arrives. */
        { gang: 'bjorn-prospectors', rep: 1,
          notes: 'A point of reputation for holding the floor. The rest of the Prospectors’ sheet is still outstanding.' }
      ],
      summary: 'Sumptown Industries called for the corpse farm a second time and lost it a second time. They filed on the Rendering in cycle one off the Cog Market, the Chymist Cult came down and held the floor, and it has sat unheld ever since at twenty-five a cycle — the richest unclaimed thing in the deep after the Writ Room. This cycle the Goliaths called for it again and the gang filed against them was the one with the better approach: Bjorn “H.C.L.F” hold two of its six walls, the Cinder Yard above it and the Blind Magazine beside it, and nobody else in the Reach has deep ground sharing a wall with it. The Prospectors came down and held the floor. This time somebody claimed it: the Rendering goes on the map in Squat colours, which makes it the second cell of the deep Bjorn own and the third anybody has written a name on. Sumptown have now filed on two corpse farms in the deep and come back up holding neither. The Goliath sheet is in and it is the strangest losing report of the campaign: nine bodies down the tunnel, which is every name on the roster and the biggest crew anybody has fielded, seven Squats seriously injured, two of them carried off, and seventy credits back up the shaft — thirty for the loss, twenty for the side job and twenty off Paid in Kind, which pays ten a body on that floor. Runt-biter turned in four experience and Wally Sump-Sucker, a hundred-and-five-credit Bruiser, put a Prospector down. Two Goliaths went out: Grub Knuckle cold, with nothing on him, which is a mercy for a fighter who needed a doctor to see this cycle at all; and Krang the Iron Dome with Personal Enmity, so a Goliath on a dirt bike now hates Alaric Drenger, a Squat Digger with one experience to his name, permanently. Drak did nothing anybody wrote down. The Prospectors have their point of reputation for holding the floor, which the result settles on its own. What is still missing is the rest of the Bjorn half — their credits, their experience, their injuries, and what Paid in Kind owes them for the two Goliaths on that floor. One thing the Goliath sheet already settles for them: Personal Enmity names the model that did it, so Alaric Drenger, a Digger with one experience to his name, is the fighter who put Krang the Iron Dome down.' }
  ]
};

/* A territory is contested exactly while a challenge for it is open, which
   is what hatches it on the map and tags it in the panel. Settle the
   challenge and the hatching goes away on its own. Works for the deep
   cells too, now that ground down there gets called for. */
const calledFor = new Set(data.challenges
  .filter((c) => c.kind === 'challenge' && c.status === 'open' && c.territory)
  .map((c) => c.territory));
for (const t of data.territories) t.contested = calledFor.has(t.id);
const missing = [...calledFor].filter((id) => !data.territories.some((t) => t.id === id));
if (missing.length) throw new Error('challenge for unknown territory: ' + missing.join(', '));
console.log('open   ' + (calledFor.size ? [...calledFor].join(', ') + ' contested' : 'nothing contested'));

writeFileSync('data/campaign.json', JSON.stringify(data, null, 2) + '\n');

/* The page asks for its script and stylesheet with ?v= on the end so a
   browser holding yesterday's copy is made to fetch today's. That used to
   be a date somebody had to remember to change, and somebody did not, so
   it is each file's own content hash now: it cannot go stale, and it does
   not change when the file has not. */
{
  const stamp = (p) => createHash('sha1').update(readFileSync(p)).digest('hex').slice(0, 10);
  const before = readFileSync('index.html', 'utf8');
  let html = before;
  for (const asset of ['assets/style.css', 'assets/app.js']) {
    const lit = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(lit + '\\?v=[A-Za-z0-9]*');
    if (!re.test(html)) throw new Error(`index.html does not ask for ${asset}?v=`);
    html = html.replace(re, `${asset}?v=${stamp(asset)}`);
  }
  if (html !== before) {
    writeFileSync('index.html', html);
    console.log('stamped  index.html, so a refresh gets the new script');
  }
}

const o = territories.filter((t) => t.section === 'outer');
console.log(`outer ${o.length}: ${o.filter(t => t.owner).length} held, ${o.filter(t => !t.owner).length} unclaimed, ${o.filter(t => t.settlement).length} settlements`);
{
  const deep = territories.filter((t) => t.section === 'inner');
  const walked = deep.filter((t) => t.surveyed);
  console.log(`inner ${deep.length}: ${walked.length
    ? walked.map((t) => t.name).join(', ') + ' walked'
    : 'all unclaimed'}`);
}
console.log(`inner border: ${innerPolygon.length} vertices; outer cells touching it: ${o.filter(t => t.bordersInner).length}`);
const reach = territories.filter((t) => t.bordersInner && t.owner);
console.log(`reach    ${reach.length} held territories touch the deep: ${reach.map((t) => t.name).join(", ") || "none"}`);
console.log(`borders  ${territories.reduce((n, t) => n + t.links.length, 0) / 2} shared across the whole sector`);
