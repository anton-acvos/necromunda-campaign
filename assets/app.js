/* The Hollow Reach — read-only campaign map.
   Reads data/campaign.json and renders the sector as filled territories
   sharing borders, plus standings and the detail panel.
   No build step, no dependencies. */

(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var NEUTRAL = '#2b2521';

  var state = { data: null, byId: {}, gangsById: {}, gatewaysById: {}, selected: null };

  /* ---------- tiny helpers ---------- */

  function el(tag, attrs, text) {
    var n = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) { if (attrs[k] != null) n.setAttribute(k, attrs[k]); }
    if (text != null) n.textContent = text;
    return n;
  }

  function h(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  /* Blocks are straight-edged convex polygons separated by streets, so the
     path is just the points. Nothing is shared between neighbours any more,
     which is why no seam-matching wiggle is needed. */
  function polygonPath(poly) {
    if (!poly || poly.length < 3) return "";
    var d = "M" + poly[0][0] + " " + poly[0][1];
    for (var i = 1; i < poly.length; i++) d += "L" + poly[i][0] + " " + poly[i][1];
    return d + "Z";
  }

  function polylinePath(pts) {
    if (!pts || pts.length < 2) return "";
    var d = "M" + pts[0][0] + " " + pts[0][1];
    for (var i = 1; i < pts.length; i++) d += "L" + pts[i][0] + " " + pts[i][1];
    return d;
  }

  /* ---------- data accessors (hidden things stay hidden) ---------- */

  function gangOf(id) {
    var g = state.gangsById[id];
    return g && !g.hidden ? g : null;
  }

  function ownerOf(t) {
    if (!t || t.hidden || !t.owner) return null;
    return gangOf(t.owner);
  }

  /* Every gang comes into the campaign on one reputation. */
  var BASE_REP = 1;

  function visibleGangs() {
    return (state.data.gangs || []).filter(function (g) { return !g.hidden; });
  }

  /* Gang rating is what the Reach is ranked on, so it orders every list
     of gangs on the site: the credit value of everything a gang can put
     on the table. Reputation breaks the tie, because a gang that has
     done more with the same models is the better gang, and the name
     breaks that, which keeps the order steady between loads instead of
     leaving it to the data file. */
  function byRating(a, b) {
    return ((b.rating || 0) - (a.rating || 0)) ||
           (repOf(b) - repOf(a)) ||
           (a.name || '').localeCompare(b.name || '');
  }

  function outerTerritories() {
    return (state.data.territories || []).filter(function (t) { return t.section === 'outer'; });
  }

  function innerTerritories() {
    return (state.data.territories || []).filter(function (t) { return t.section === 'inner'; });
  }

  /* An expedition names a deep holding before anyone has walked it, so the
     map has to say which cells are spoken for. A settled one drops off the
     map: the mark is about what is still to be fought over. */
  function expeditionsOn(id) {
    return (state.data.challenges || []).filter(function (c) {
      return c.kind === 'expedition' && c.target === id &&
             (c.status || 'open') !== 'settled';
    });
  }

  /* A challenge names ground that is already on the map, held or not. While
     one is open the ground is hatched and tagged, on both sides of the
     section border: the deep gets called for now too. */
  function challengesOn(id) {
    return (state.data.challenges || []).filter(function (c) {
      return c.kind === 'challenge' && c.territory === id &&
             (c.status || 'open') !== 'settled';
    });
  }

  /* The hatching that marks contested ground. Held ground keeps the
     near-white pattern, which reads over any gang colour including yellow.
     Ground nobody holds has no colour of its own to protect, so it gets the
     colours of whoever is calling for it: a stripe each, over the unclaimed
     brown. Two gangs make two stripes; a third claim would make three. */
  function contestFill(t) {
    var calls = challengesOn(t.id);
    if (!calls.length) return null;
    if (t.owner) return 'url(#hatch-contested)';

    var colors = [];
    calls.forEach(function (c) {
      [c.challenger, c.defender].forEach(function (gid) {
        var g = gid ? gangOf(gid) : null;
        if (g && g.color && colors.indexOf(g.color) < 0) colors.push(g.color);
      });
    });
    if (!colors.length) return 'url(#hatch-contested)';

    var pid = 'hatch-call-' + t.id;
    var defs = document.querySelector('#map defs');
    if (defs && !document.getElementById(pid)) {
      var step = 15;
      var pat = el('pattern', {
        id: pid, class: 'gen-hatch',
        width: step * colors.length, height: 10,
        patternTransform: 'rotate(45)', patternUnits: 'userSpaceOnUse'
      });
      colors.forEach(function (col, i) {
        pat.appendChild(el('line', {
          x1: i * step + step / 2, y1: 0, x2: i * step + step / 2, y2: 10,
          stroke: col, 'stroke-width': step - 3.5, opacity: 0.5
        }));
      });
      defs.appendChild(pat);
    }
    return 'url(#' + pid + ')';
  }

  function displayName(t) {
    return t.name || t.designation || t.id;
  }

  /* The experience ladder out of the book. LEVEL_FLOOR[i] is the lowest
     total that reaches level i + 1, so the level is the last floor the
     total has cleared. The bands are uneven on purpose: three points a
     level at the bottom, twenty-four at the top.

     Titles change every fourth level, and the printed table has a gap
     between 204 and 208 that has to be somebody's typo, so level 20
     starts at 205 and nobody falls down the hole.

     A total below the first floor has no level: a fighter the log has
     never paid and whose sheet says nothing is not a Rookie, they are
     an unknown. */
  var LEVEL_FLOOR = [1, 4, 7, 10, 13, 19, 25, 31, 37, 49, 61, 73,
                     85, 97, 109, 121, 133, 157, 181, 205, 229];

  function levelOf(total) {
    if (total == null || total < LEVEL_FLOOR[0]) return null;
    var i = LEVEL_FLOOR.length - 1;
    while (i > 0 && total < LEVEL_FLOOR[i]) i -= 1;
    var level = i + 1;
    var title = level >= 21 ? 'Legend of the Underhive'
              : level >= 17 ? 'Gang legend'
              : level >= 13 ? 'Gang hero'
              : level >= 9  ? 'Gang exemplar'
              : level >= 5  ? 'Gang member'
              :               'Rookie';
    /* What it takes to climb, for the tooltip. The top of the ladder
       has nothing above it. */
    var next = level < LEVEL_FLOOR.length ? LEVEL_FLOOR[level] : null;
    return { level: level, title: title, next: next };
  }

  /* ---------- map ---------- */

  function wrapLabel(name) {
    if (name.length <= 13) return [name];
    var words = name.split(' ');
    if (words.length < 2) return [name];
    var best = 1, bestDiff = Infinity;
    for (var i = 1; i < words.length; i++) {
      var left = words.slice(0, i).join(' ').length;
      var right = words.slice(i).join(' ').length;
      var diff = Math.abs(left - right);
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    }
    return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
  }

  function drawMap() {
    var map = state.data.map || {};
    var svg = document.getElementById('map');
    if (map.viewBox) svg.setAttribute('viewBox', map.viewBox);

    var gBound = document.getElementById('layer-boundary');
    var gTunnels = document.getElementById('layer-tunnels');
    var gLand = document.getElementById('layer-land');
    var gInner = document.getElementById('layer-inner');
    var gGates = document.getElementById('layer-gateways');
    var gLabels = document.getElementById('layer-labels');
    [gBound, gTunnels, gLand, gInner, gGates, gLabels].forEach(function (n) { n.textContent = ''; });

    /* The per-territory call patterns are built as the cells are drawn, so
       the old ones go out with the old cells. */
    Array.prototype.forEach.call(document.querySelectorAll('#map defs .gen-hatch'),
      function (n) { n.parentNode.removeChild(n); });

    /* No sector outline is drawn: the blocks jut out past the circle they
       were clipped to, so their own edges are the silhouette. */

    /* Tunnels run under the blocks and show through the gaps the inset
       leaves, so a channel reads as a space between buildings rather than a
       line drawn over them. */
    (state.data.tunnels || []).forEach(function (t) {
      var d = polylinePath(t.path);
      if (!d) return;
      var group = el('g', {
        class: 'tunnel',
        'data-id': t.id,
        tabindex: '0',
        role: 'button',
        'aria-label': t.name + ', tunnel'
      });
      group.appendChild(el('path', {
        d: d, class: 'tunnel-channel', 'stroke-width': t.width || 22
      }));
      group.appendChild(el('path', {
        d: d, class: 'tunnel-spine', 'stroke-width': Math.max(2, (t.width || 22) * 0.16)
      }));
      group.addEventListener('click', function () { select(t.id, true); });
      group.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(t.id, true); }
      });
      gTunnels.appendChild(group);
    });

    /* the charted ring */
    outerTerritories().forEach(function (t) {
      if (!t.polygon) return;
      var g = ownerOf(t);
      var group = el('g', {
        class: 'territory' + (t.settlement ? ' is-settlement' : ''),
        'data-id': t.id,
        tabindex: '0',
        role: 'button',
        'aria-label': t.name + ', ' + (g ? 'held by ' + g.name : 'unclaimed')
      });

      var d = polygonPath(t.polygon);

      group.appendChild(el('path', {
        d: d,
        class: 'territory-shape',
        fill: g ? g.color : NEUTRAL,
        'fill-opacity': g ? 0.55 : 1
      }));

      var hatch = contestFill(t);
      if (hatch) {
        group.appendChild(el('path', { d: d, class: 'territory-overlay', fill: hatch }));
      }

      group.addEventListener('click', function () { select(t.id, true); });
      group.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(t.id, true); }
      });

      gLand.appendChild(group);

      /* label */
      var lines = wrapLabel(t.name);
      var baseY = t.labelY - (lines.length > 1 ? 8 : 0);
      lines.forEach(function (line, i) {
        gLabels.appendChild(el('text', {
          x: t.labelX, y: baseY + i * 19, class: 'territory-name'
        }, line));
      });
      gLabels.appendChild(el('text', {
        x: t.labelX, y: baseY + lines.length * 19 + 1, class: 'territory-owner'
      }, g ? (g.short || g.house) : 'unclaimed'));

      if (t.settlement) {
        gLabels.appendChild(el('path', {
          d: settlementMark(t.labelX, baseY - 24),
          class: 'settlement-mark'
        }));
      }
    });

    /* The deep: the ground is charted into its holdings, but nothing is known
       about any of them. The fog and the dashed section edge sit above the
       cells and ignore the pointer, so clicks land on a holding. */
    var inner = map.inner;
    var innerD = inner && inner.polygon ? polygonPath(inner.polygon) : null;

    /* The fog and the glow are the deep being unknown. A holding somebody
       has walked is known, so they are cut out around it: the region path
       carries each charted cell as a second sub-path and the even-odd rule
       turns them into holes. The cells lie wholly inside the region and
       never overlap, so the holes come out clean. */
    var chartedD = innerTerritories()
      .filter(function (t) { return t.surveyed && t.polygon; })
      .map(function (t) { return polygonPath(t.polygon); })
      .join(' ');
    var fogD = innerD ? innerD + (chartedD ? ' ' + chartedD : '') : null;

    if (innerD) {
      gInner.appendChild(el('path', {
        d: fogD, class: 'inner-fill', 'fill-rule': 'evenodd'
      }));
    }

    innerTerritories().forEach(function (t) {
      if (!t.polygon) return;
      var g = ownerOf(t);
      var bids = expeditionsOn(t.id);
      var calls = challengesOn(t.id);
      var bidder = bids.length ? gangOf(bids[0].challenger) : null;
      var group = el('g', {
        class: 'territory is-deep' + (bids.length ? ' is-target' : ''),
        'data-id': t.id,
        tabindex: '0',
        role: 'button',
        'aria-label': displayName(t) +
          (g ? ', held by ' + g.name : (t.surveyed ? ', walked' : ', unsurveyed')) +
          (bids.length ? ', expedition target' : '') +
          (calls.length ? ', contested' : '')
      });

      /* A hover tooltip, because the coloured outline alone does not say
         whose expedition it is, and the hatching does not say whose call. */
      if (bids.length || calls.length) {
        group.appendChild(el('title', {}, bids.map(function (c) {
          var ch = gangOf(c.challenger), df = gangOf(c.defender);
          return 'Expedition: ' + (ch ? ch.name : c.challenger) +
                 (df ? ' against ' + df.name : ', nobody paired with it yet');
        }).concat(calls.map(function (c) {
          var ch = gangOf(c.challenger), df = gangOf(c.defender);
          return 'Challenge: ' + (ch ? ch.name : c.challenger) +
                 (df ? ' against ' + df.name : ', undefended');
        })).join('\n')));
      }

      /* Held: the gang's colour. Walked but unheld: the same brown the
         charted ring uses for ground nobody has claimed, so the two read
         alike. Never walked: the dark the stylesheet gives it. */
      /* Walked ground is drawn with the charted ring's class, so a holding
         nobody holds looks the same whichever side of the border it is on.
         Only ground nobody has walked keeps the deep's dark. */
      group.appendChild(el('path', {
        d: polygonPath(t.polygon),
        class: t.surveyed ? 'territory-shape' : 'deep-shape',
        fill: g ? g.color : (t.surveyed ? NEUTRAL : null),
        'fill-opacity': g ? (t.surveyed ? 0.55 : 0.5) : (t.surveyed ? 1 : null)
      }));

      var deepHatch = contestFill(t);
      if (deepHatch) {
        group.appendChild(el('path', {
          d: polygonPath(t.polygon), class: 'territory-overlay', fill: deepHatch
        }));
      }

      group.addEventListener('click', function () { select(t.id, true); });
      group.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(t.id, true); }
      });
      gInner.appendChild(group);

      /* The outline goes in the label layer so it sits over the fog; in
         the cell layer the fog would wash it out. */
      if (bids.length) {
        gLabels.appendChild(el('path', {
          d: polygonPath(t.polygon),
          class: 'deep-target',
          stroke: bidder ? bidder.color : 'var(--warn)'
        }));
      }

      var subY;
      if (g) {
        /* A cell with an owner is ordinary ground that happens to be below
           the border, so it is labelled the way the ring is: the deep's own
           lettering is pitched to read over fog, not over a gang colour. */
        var dLines = wrapLabel(t.name || t.designation || t.id);
        var dBase = t.labelY - (dLines.length > 1 ? 8 : 0) - 2;
        dLines.forEach(function (line, i) {
          gLabels.appendChild(el('text', {
            x: t.labelX, y: dBase + i * 19, class: 'territory-name'
          }, line));
        });
        subY = dBase + dLines.length * 19 + 1;
      } else {
        gLabels.appendChild(el('text', {
          x: t.labelX, y: t.labelY - 1,
          class: 'deep-name' + (t.surveyed ? ' is-walked' : '')
        }, t.surveyed && t.name ? t.name : (t.designation || t.id)));
        subY = t.labelY + 14;
      }
      if (g) {
        /* Ground with an owner reads the same on both sides of the border:
           the deep's dim blue is for cells nobody holds, and it disappears
           over a gang colour. */
        gLabels.appendChild(el('text', {
          x: t.labelX, y: subY, class: 'territory-owner'
        }, g.short || g.house));
        subY += 15;
      }
      if (bids.length) {
        gLabels.appendChild(el('text', {
          x: t.labelX, y: subY, class: 'deep-bid',
          fill: bidder ? bidder.color : 'var(--warn)'
        }, bids.length > 1 ? bids.length + ' expeditions'
                           : '\u25b8 ' + (bidder ? (bidder.short || bidder.house) : 'expedition')));
      }
    });

    if (innerD) {
      gInner.appendChild(el('path', {
        d: fogD, class: 'inner-fog', 'fill-rule': 'evenodd'
      }));
      gInner.appendChild(el('path', { d: innerD, class: 'inner-edge' }));
    }

    /* the two known ways in */
    (state.data.gateways || []).forEach(function (gw) {
      var group = el('g', {
        class: 'gateway' + (gw.contested ? ' is-contested' : ''),
        'data-id': gw.id,
        tabindex: '0',
        role: 'button',
        'aria-label': gw.name + ', entrance to the uncharted deep'
      });

      group.appendChild(el('circle', { cx: gw.x, cy: gw.y, r: 26, class: 'gateway-halo' }));
      group.appendChild(el('path', { d: diamond(gw.x, gw.y, 17), class: 'gateway-mark' }));
      group.appendChild(el('path', { d: diamond(gw.x, gw.y, 7), class: 'gateway-core' }));
      group.addEventListener('click', function () { select(gw.id, true); });
      group.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(gw.id, true); }
      });
      gGates.appendChild(group);

      /* Sit the label inside the deep: outside it collides with the name of
         whichever charted holding the way in opens from. */
      var cxDeep = inner && inner.labelX != null ? inner.labelX : gw.x;
      var cyDeep = inner && inner.labelY != null ? inner.labelY : gw.y;
      var vx = cxDeep - gw.x, vy = cyDeep - gw.y;
      var vlen = Math.sqrt(vx * vx + vy * vy) || 1;
      gLabels.appendChild(el('text', {
        x: gw.x + (vx / vlen) * 46,
        y: gw.y + (vy / vlen) * 46 + 5,
        class: 'gateway-name'
      }, gw.name));
    });

    /* A way in sits on the deep border and its name reaches inside, which can
       land on the designation of the holding behind it. Nudge the designation
       clear rather than let the two overlap. */
    var wayNames = Array.prototype.slice.call(gLabels.querySelectorAll('.gateway-name'));
    var PAD = 7;
    Array.prototype.forEach.call(gLabels.querySelectorAll('.deep-name, .deep-sub'), function (n) {
      wayNames.forEach(function (lab) {
        var A = lab.getBBox(), B = n.getBBox();
        var dx = (B.x + B.width / 2) - (A.x + A.width / 2);
        var dy = (B.y + B.height / 2) - (A.y + A.height / 2);
        var needX = (A.width + B.width) / 2 + PAD - Math.abs(dx);
        var needY = (A.height + B.height) / 2 + PAD - Math.abs(dy);
        if (needX <= 0 || needY <= 0) return;          // boxes already clear
        if (needX < needY) {
          n.setAttribute('x', Number(n.getAttribute('x')) + (dx < 0 ? -needX : needX));
        } else {
          n.setAttribute('y', Number(n.getAttribute('y')) + (dy < 0 ? -needY : needY));
        }
      });
    });
  }

  function diamond(x, y, r) {
    return 'M' + x + ' ' + (y - r) + 'L' + (x + r) + ' ' + y +
           'L' + x + ' ' + (y + r) + 'L' + (x - r) + ' ' + y + 'Z';
  }

  function settlementMark(x, y) {
    var r = 7, d = '';
    for (var i = 0; i < 10; i++) {
      var rad = i % 2 === 0 ? r : r * 0.44;
      var a = (-90 + i * 36) * Math.PI / 180;
      d += (i ? 'L' : 'M') + (x + Math.cos(a) * rad).toFixed(1) + ' ' + (y + Math.sin(a) * rad).toFixed(1);
    }
    return d + 'Z';
  }

  /* ---------- selection ---------- */

  function select(id, updateHash) {
    if (id === 'campaign' || id === 'gangs' || id === 'heroes' ||
        id === 'archeotech' || id === 'triumphs' || id === 'memorial') {
      showTab(id);
      if (id === 'heroes') drawHeroes();
      if (updateHash && window.location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
      return;
    }
    showTab('map');
    state.selected = id;

    Array.prototype.forEach.call(
      document.querySelectorAll('.territory, .gateway, .tunnel'),
      function (n) { n.classList.toggle('is-selected', n.getAttribute('data-id') === id); }
    );
    if (id === 'uncharted') renderInnerRegionDetail();
    else if (state.gatewaysById[id]) renderGatewayDetail(state.gatewaysById[id]);
    else if ((state.tunnelsById || {})[id]) renderTunnelDetail(state.tunnelsById[id]);
    else if (state.byId[id]) renderTerritoryDetail(state.byId[id]);
    else return;

    if (updateHash && window.location.hash !== '#' + id) {
      history.replaceState(null, '', '#' + id);
    }
  }

  function detailBox() {
    var box = document.getElementById('detail');
    box.textContent = '';
    return box;
  }

  function kvList(pairs) {
    var dl = h('dl', 'kv');
    pairs.forEach(function (pair) {
      if (!pair[1]) return;
      var row = h('div');
      row.appendChild(h('dt', null, pair[0]));
      row.appendChild(h('dd', null, pair[1]));
      dl.appendChild(row);
    });
    return dl;
  }

  function renderTerritoryDetail(t) {
    var box = detailBox();
    var g = ownerOf(t);

    var head = h('div', 'detail-head');
    head.appendChild(h('h3', null, displayName(t)));
    if (t.type && !t.settlement) head.appendChild(h('span', 'tag', t.type));
    if (t.settlement) head.appendChild(h('span', 'tag settlement', 'Stronghold'));
    if (t.section === 'inner' && !t.surveyed) {
      head.appendChild(h('span', 'tag unsurveyed', 'Unsurveyed'));
    }
    if (t.section === 'inner' && t.surveyed) {
      head.appendChild(h('span', 'tag deep-tag', 'In the deep'));
      /* Ground that has been called for is not open to a call: somebody
         has already made the one that counts. */
      if (!t.owner && !t.contested) {
        head.appendChild(h('span', 'tag is-open', 'Open to a call'));
      }
    }
    if (t.section === 'inner' && expeditionsOn(t.id).length) {
      head.appendChild(h('span', 'tag target', 'Expedition target'));
    }
    if (t.contested) head.appendChild(h('span', 'tag contested', 'Contested'));
    box.appendChild(head);

    var bar = h('div', 'owner-bar');
    bar.style.borderLeftColor = g ? g.color : 'var(--line-bright)';
    if (g) {
      var names = h('div');
      names.appendChild(h('div', 'owner-name', g.name));
      names.appendChild(h('div', 'owner-house', g.house + (g.player ? ' · ' + g.player : '')));
      if (g.motto) names.appendChild(h('div', 'owner-motto', '“' + g.motto + '”'));
      bar.appendChild(names);
    } else {
      bar.appendChild(h('div', 'owner-name', 'Unclaimed'));
    }
    box.appendChild(bar);

    /* Anything another gang has been allowed to do on this ground. It sits
       under the owner, because it is a thing the owner granted. */
    if (g) {
      accordsNow().filter(function (a) {
        return accordSides(a).indexOf(g.id) >= 0;
      }).forEach(function (a) {
        var who = gangOf(accordOther(a, g.id));
        var p = h('p', 'notes is-accord');
        p.appendChild(h('b', null, a.kind || 'Agreement'));
        p.appendChild(document.createTextNode(
          ' — with ' + (who ? who.name : '—') + ', ' + accordUntil(a) + '.'));
        box.appendChild(p);
      });
    }

    if (t.section === 'inner' && !t.surveyed) {
      box.appendChild(h('p', 'notes',
        'The ground is charted and nothing else is. What this holding is, what it is worth and whatever already lives in it all get written down the first time a gang walks it.'));
      expeditionsOn(t.id).forEach(function (c) {
        var ch = gangOf(c.challenger), df = gangOf(c.defender);
        box.appendChild(h('p', 'notes is-bid',
          (ch ? ch.name : c.challenger) + ' are going down for it' +
          (c.cycle != null ? ' in cycle ' + c.cycle : '') + '. ' +
          (df ? (df.name + ' drew the defence.') : 'Nobody paired with it yet.')));
      });
      box.appendChild(neighbourNav(t));
      return;
    }

    var dl = kvList([
      ['Income', incomeText(t)],
      ['Boon', t.boon],
      ['Standing', t.standing],
      ['Battlefield effect', t.effect]
    ]);

    var fought = (state.data.battles || []).filter(function (b) { return b.territory === t.id; });
    if (fought.length) {
      var last = fought[fought.length - 1];
      var w = last.winner ? gangOf(last.winner) : null;
      var row = h('div');
      row.appendChild(h('dt', null, 'Last result'));
      row.appendChild(h('dd', null, last.scenario + ' — ' +
        (w ? w.name + (t.section === 'inner' ? ' charted it' : ' took it')
           : 'no decisive result')));
      dl.appendChild(row);
    }
    box.appendChild(dl);

    if (t.notes) box.appendChild(h('p', 'notes', t.notes));

    var nav = neighbourNav(t);
    if (nav.childNodes.length) box.appendChild(nav);
  }

  function neighbourNav(t) {
    var nav = h('div', 'neighbours');
    (t.tunnels || []).forEach(function (tid) {
      var tun = (state.tunnelsById || {})[tid];
      if (!tun) return;
      var b = linkBtn(tid, tun.name);
      b.classList.add('is-tunnel');
      nav.appendChild(b);
    });
    (t.links || []).forEach(function (nid) {
      var n = state.byId[nid];
      if (!n) return;
      nav.appendChild(linkBtn(n.id, displayName(n)));
    });
    if (t.section === 'outer' && t.bordersInner) {
      nav.appendChild(linkBtn('uncharted', 'Uncharted Deep'));
    }
    return nav;
  }

  function linkBtn(id, label) {
    var b = h('button', 'neighbour-btn', label);
    b.type = 'button';
    b.addEventListener('click', function () { select(id, true); });
    return b;
  }

  function renderInnerRegionDetail() {
    var inner = (state.data.map || {}).inner || {};
    var box = detailBox();

    var head = h('div', 'detail-head');
    head.appendChild(h('h3', null, inner.label || 'Uncharted Deep'));
    head.appendChild(h('span', 'tag unsurveyed', 'Unsurveyed'));
    box.appendChild(head);

    var list = innerTerritories();
    var spoken = list.filter(function (t) { return expeditionsOn(t.id).length; });
    box.appendChild(kvList([
      ['Holdings', (function () {
        var walked = list.filter(function (t) { return t.surveyed; });
        return list.length + ' known to exist, ' +
               (walked.length
                 ? walked.length + ' charted: ' +
                   walked.map(function (t) { return displayName(t); }).join(', ')
                 : 'none surveyed');
      })()],
      ['Ways in', (state.data.gateways || []).length + ' found so far'],
      ['Spoken for', spoken.length
        ? spoken.map(function (t) { return t.designation || t.id; }).join(', ') +
          ' \u2014 expeditions named them this cycle'
        : null]
    ]));

    if (inner.blurb) box.appendChild(h('p', 'notes', inner.blurb));

    var nav = h('div', 'neighbours');
    (state.data.gateways || []).forEach(function (gw) { nav.appendChild(linkBtn(gw.id, gw.name)); });
    box.appendChild(nav);
  }

  function renderTunnelDetail(t) {
    var box = detailBox();

    var head = h('div', 'detail-head');
    head.appendChild(h('h3', null, t.name));
    head.appendChild(h('span', 'tag tunnel-tag', 'Tunnel'));
    box.appendChild(head);

    var mouth = t.mouth ? state.byId[t.mouth] : null;
    var gw = t.gateway ? state.gatewaysById[t.gateway] : null;
    var along = (state.data.territories || []).filter(function (x) {
      return (x.tunnels || []).indexOf(t.id) !== -1;
    });

    box.appendChild(kvList([
      ['Runs from', mouth ? displayName(mouth) : null],
      ['Comes out at', gw ? gw.name : null],
      ['Territories on it', along.length + ' along its length']
    ]));

    if (t.notes) box.appendChild(h('p', 'notes', t.notes));

    var nav = h('div', 'neighbours');
    along.forEach(function (x) { nav.appendChild(linkBtn(x.id, displayName(x))); });
    if (gw) nav.appendChild(linkBtn(gw.id, gw.name));
    box.appendChild(nav);
  }

  function renderGatewayDetail(gw) {
    var box = detailBox();

    var head = h('div', 'detail-head');
    head.appendChild(h('h3', null, gw.name));
    head.appendChild(h('span', 'tag', 'Way in'));
    if (gw.contested) head.appendChild(h('span', 'tag contested', 'Disputed'));
    box.appendChild(head);

    var found = gw.discoveredBy ? gangOf(gw.discoveredBy) : null;
    var from = (gw.from || []).map(function (id) {
      var t = state.byId[id];
      return t ? displayName(t) : id;
    }).join(' and ');

    box.appendChild(kvList([
      ['Found by', found ? found.name : gw.discoveredBy],
      ['Reached from', from]
    ]));

    if (gw.notes) box.appendChild(h('p', 'notes', gw.notes));

    var nav = h('div', 'neighbours');
    (gw.from || []).forEach(function (id) {
      var t = state.byId[id];
      if (t) nav.appendChild(linkBtn(t.id, displayName(t)));
    });
    nav.appendChild(linkBtn('uncharted', 'Uncharted Deep'));
    box.appendChild(nav);
  }

  /* ---------- standings ---------- */

  function drawStandings() {
    var counts = {}, settlements = {};
    visibleGangs().forEach(function (g) { counts[g.id] = 0; settlements[g.id] = 0; });

    var unclaimedOuter = 0;
    outerTerritories().forEach(function (t) {
      var g = ownerOf(t);
      if (g) {
        counts[g.id]++;
        if (t.settlement) settlements[g.id]++;
      } else {
        unclaimedOuter++;
      }
    });

    /* Rating leads, then reputation; ground held breaks a tie between
       two gangs the same size with the same standing. */
    var sorted = visibleGangs().slice().sort(function (a, b) {
      return ((b.rating || 0) - (a.rating || 0)) ||
             (repOf(b) - repOf(a)) ||
             (counts[b.id] - counts[a.id]) ||
             (a.name || '').localeCompare(b.name || '');
    });

    var body = document.getElementById('standings-body');
    body.textContent = '';
    sorted.forEach(function (g) {
      var tr = h('tr');

      var td1 = h('td');
      var cell = h('div', 'gang-cell');
      var sw = h('span', 'swatch');
      sw.style.background = g.color;
      cell.appendChild(sw);
      var stack = h('div');
      stack.appendChild(h('div', 'gang-name', g.name));
      stack.appendChild(h('div', 'gang-player', g.house));
      cell.appendChild(stack);
      td1.appendChild(cell);
      tr.appendChild(td1);

      tr.appendChild(h('td', 'num', g.rating != null ? String(g.rating) : '—'));
      tr.appendChild(h('td', 'num', String(counts[g.id])));
      tr.appendChild(h('td', 'num', String(repOf(g))));
      body.appendChild(tr);
    });

    document.getElementById('neutral-count').textContent =
      unclaimedOuter + ' of ' + outerTerritories().length +
      ' charted territories unclaimed · ' +
      innerTerritories().filter(function (t) { return !t.surveyed; }).length +
      ' deep holdings unsurveyed.';
  }

  /* ---------- the campaign plan ----------

     One number moves the campaign on: campaign.cycle. Which phase that falls
     in is worked out from campaign.phases, so the two can never disagree. */

  function phasePlan() {
    var phases = (state.data.campaign || {}).phases || [];
    var n = 0;
    return phases.map(function (p) {
      var from = n + 1;
      n += Math.max(1, p.cycles || 1);
      return { phase: p, from: from, to: n };
    });
  }

  function totalCycles() {
    var plan = phasePlan();
    return plan.length ? plan[plan.length - 1].to : 0;
  }

  /* How a moment in the campaign is named: the cycle, and the phase that
     cycle falls in. Nothing the players read is dated by the calendar. */
  function whenOf(cycle) {
    if (cycle == null) return { cycle: null, phase: null, label: 'Before the log' };
    var p = phaseOfCycle(cycle);
    return {
      cycle: cycle,
      phase: p ? p.name.replace(/ Phase$/, '') : null,
      label: 'Cycle ' + cycle + (p ? ' \u00b7 ' + p.name.replace(/ Phase$/, '') : '')
    };
  }

  /* An agreement runs to the end of a named phase, so the cycle it expires
     on is worked out from the plan rather than written down twice. One that
     has run out is not shown at all: the board is what is true now. */
  function accordsNow() {
    var cur = (state.data.campaign || {}).cycle;
    return (state.data.accords || []).filter(function (a) {
      var band = phasePlan().filter(function (b) { return b.phase.id === a.phase; })[0];
      if (!band || cur == null) return false;
      return cur >= (a.from || band.from) && cur <= band.to;
    });
  }

  /* An accord is either one-sided, with a gang granting another something,
     or mutual, with two sides and no direction. Both shapes answer the same
     question: who is in it. */
  function accordSides(a) {
    return a.between || [a.grantor, a.grantee].filter(Boolean);
  }

  function accordOther(a, id) {
    return accordSides(a).filter(function (x) { return x !== id; })[0];
  }

  function accordUntil(a) {
    var band = phasePlan().filter(function (b) { return b.phase.id === a.phase; })[0];
    if (!band) return '';
    return 'to the end of cycle ' + band.to;
  }

  function phaseOfCycle(cycle) {
    var hit = phasePlan().filter(function (b) { return cycle >= b.from && cycle <= b.to; })[0];
    return hit ? hit.phase : null;
  }

  function drawTimeline() {
    var c = state.data.campaign || {};
    var host = document.getElementById('panel-campaign');
    var plan = phasePlan();
    var cur = c.cycle;
    host.textContent = '';
    if (!plan.length) {
      host.appendChild(h('p', 'detail-empty', 'No campaign plan in the data yet.'));
      return;
    }

    var head = h('div', 'plan-head');
    var now = phaseOfCycle(cur);
    head.appendChild(h('h2', null, now ? now.name : 'Campaign'));
    var into = now ? (cur - plan.filter(function (b) { return b.phase === now; })[0].from + 1) : 0;
    var span = now ? Math.max(1, now.cycles || 1) : 0;
    head.appendChild(h('p', 'plan-where',
      'Cycle ' + cur + ' of ' + totalCycles() + (now ? ' — cycle ' + into + ' of ' + span + ' in this phase' : '')));
    host.appendChild(head);

    var track = h('div', 'track');
    plan.forEach(function (b) {
      var where = cur > b.to ? 'is-past' : (cur < b.from ? 'is-ahead' : 'is-now');
      var band = h('div', 'band ' + where + (b.phase.kind ? ' is-' + b.phase.kind : ''));

      band.appendChild(h('h3', 'band-name', b.phase.name));
      band.appendChild(h('p', 'band-span',
        b.from === b.to ? 'Cycle ' + b.from : 'Cycles ' + b.from + '–' + b.to));

      var chips = h('div', 'band-cycles');
      for (var n = b.from; n <= b.to; n++) {
        var mark = n < cur ? 'is-past' : (n === cur ? 'is-now' : 'is-ahead');
        var chip = h('span', 'cyc ' + mark, String(n));
        chip.title = 'Cycle ' + n + (n === cur ? ' — where we are' : (n < cur ? ' — done' : ' — to come'));
        chips.appendChild(chip);
      }
      band.appendChild(chips);
      if (b.phase.blurb) band.appendChild(h('p', 'band-blurb', b.phase.blurb));
      track.appendChild(band);
    });
    host.appendChild(track);

    /* The cycle reads left to right: what was called, and what that adds
       up to per gang. Side by side because they are the same question
       asked two ways, and because the count is short. */
    var cols = h('div', 'cycle-cols');
    cols.appendChild(renderSlate());
    cols.appendChild(renderTally());
    host.appendChild(cols);
    host.appendChild(renderLog());

    var foot = h('p', 'hint plan-hint',
      'Each player may issue one challenge per cycle, and the arbitrator may allow another ' +
      'when a cycle runs light. The arbitrator moves the campaign on by ' +
      'raising "cycle" in data/campaign.json.');
    host.appendChild(foot);
  }

  /* What is left to play, in the order it was called. A settled
     challenge is a game, and a game has a record: it belongs in the log
     underneath with its crews, its credits and its casualties, not up
     here as a line saying who won. Carrying both meant the top of the
     cycle grew as the cycle went on, and the thing a reader actually
     wants from it — what is still outstanding — got shorter and harder
     to find. A count says how many have gone, and that is enough.

     An expedition names the holding it was nominated for. The designation
     is all anyone gets — the map already lets you click any deep tile and
     read it, and nothing is known about what is in one until a gang walks
     it. Two expeditions nominating neighbours is the interesting part, and
     it only reads that way if the board is on the table. */
  /* What to call a battle out loud: what was played, and where. The id is
     for the data; this is for the page. */
  function battleName(b) {
    if (!b) return 'a battle';
    var t = b.territory ? state.byId[b.territory] : null;
    return (b.scenario || 'Battle') + (t ? ' at ' + displayName(t) : '');
  }

  /* Jump to that battle in the log, wherever the reader is. */
  function goToLog(id) {
    showTab('campaign');
    var row = document.getElementById('log-' + id);
    if (!row) return;
    if (row.scrollIntoView) row.scrollIntoView({ block: 'center' });
    row.classList.remove('is-flash');
    /* reading offsetWidth restarts the animation on a second click */
    void row.offsetWidth;
    row.classList.add('is-flash');
  }

  function logLink(b) {
    var btn = h('button', 'log-link', battleName(b));
    btn.type = 'button';
    btn.addEventListener('click', function () { goToLog(b.id); });
    return btn;
  }

  function battleOf(id) {
    var found = (state.data.battles || []).filter(function (b) { return b.id === id; });
    return found.length ? found[0] : null;
  }

  /* A gang as it reads in a title: its colour, then its short name, both
     at the same weight as the other side of the fight. */
  function gangSide(id) {
    var g = gangOf(id);
    var side = h('span', 'slate-side');
    if (g) {
      var sw = h('span', 'swatch');
      sw.style.background = g.color;
      side.appendChild(sw);
    }
    side.appendChild(h('strong', null, g ? (g.short || g.name) : id));
    return side;
  }

  /* Not every call is answered by a gang. Something that lives down
     there is still the other side of the fight, so it gets the same
     slot on the slate as a gang would, without a swatch, because it
     has no colour on the map and holds no ground. */
  function adversaryOf(id) {
    var all = state.data.adversaries || [];
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  function adversaryName(id) {
    var a = adversaryOf(id);
    return a ? a.name : id;
  }

  function adversarySide(id) {
    var side = h('span', 'slate-side is-adversary');
    side.appendChild(h('strong', null, adversaryName(id)));
    return side;
  }

  function renderSlate() {
    var cycle = (state.data.campaign || {}).cycle;
    var called = (state.data.challenges || []).filter(function (c) {
      return c.cycle == null || c.cycle === cycle;
    });
    var open = called.filter(function (c) {
      return (c.status || 'open') !== 'settled';
    });
    var gone = called.length - open.length;

    var wrap = h('section', 'slate');
    if (!called.length) {
      wrap.appendChild(h('p', 'hint', 'Nothing called yet this cycle.'));
      return wrap;
    }

    /* The one line that says what became of the rest, so a reader who
       remembers a fight being called does not think it was dropped. */
    var line;
    if (!open.length) {
      line = 'Everything called this cycle has been played. ' +
             (gone === 1 ? 'The game is in the log below.'
                         : 'All ' + gone + ' games are in the log below.');
    } else {
      line = (open.length === 1 ? 'One fight still outstanding'
                                : open.length + ' fights still outstanding') +
             (gone ? ', and ' + gone + ' already played \u2014 those are in the ' +
                     'log below, with their crews.'
                   : '. Nothing has been played yet.');
    }
    wrap.appendChild(h('p', 'hint slate-left', line));

    if (!open.length) return wrap;

    var list = h('ol', 'slate-list');
    open.forEach(function (c, i) {
      var row = h('li', 'slate-row');
      row.appendChild(h('span', 'slate-no', String(i + 1)));

      var body = h('div', 'slate-body');
      var what = h('p', 'slate-what');

      what.appendChild(gangSide(c.challenger));
      what.appendChild(h('span', 'slate-v', 'v'));
      what.appendChild(c.defender ? gangSide(c.defender)
                      : c.adversary ? adversarySide(c.adversary)
                                    : h('span', 'slate-side is-waiting', 'nobody yet'));

      var stake = state.byId[c.kind === 'expedition' ? c.target : c.territory];
      what.appendChild(h('span', 'slate-at', 'at'));
      if (stake) {
        var where = linkBtn(stake.id, displayName(stake));
        where.classList.add('slate-where');
        what.appendChild(where);
      } else {
        what.appendChild(h('span', 'slate-side is-waiting',
          c.kind === 'expedition' ? 'the deep' : 'ground off the map'));
      }
      body.appendChild(what);

      var under = standingOf(c);
      if (under) body.appendChild(h('p', 'slate-who', under));
      if (c.prize) body.appendChild(h('p', 'slate-prize', c.prize));
      if (c.notes) body.appendChild(h('p', 'slate-note', c.notes));
      /* A gang has a card of its own to hang a sheet off. Whatever is
         down there does not, so its sheet hangs off the call. */
      var adv = c.adversary ? adversaryOf(c.adversary) : null;
      if (adv) {
        if (adv.blurb) body.appendChild(h('p', 'slate-note', adv.blurb));
        if (adv.roster) {
          var p = h('p', 'slate-note');
          var link = h('a', 'slate-link', 'The sheet is on the Archeotech page');
          link.href = '#archeotech';
          p.appendChild(link);
          p.appendChild(document.createTextNode(', with what comes off it.'));
          body.appendChild(p);
        }
      }

      row.appendChild(body);
      row.appendChild(h('span', 'tag is-open', 'Outstanding'));
      list.appendChild(row);
    });

    wrap.appendChild(list);
    return wrap;
  }

  /* The line under the title, where there is one to add. The title already
     names both gangs and the ground, so this only speaks when it says
     something the title cannot: how two gangs came to be in the same part
     of the deep, or that nobody has been put opposite this one yet. */
  function standingOf(c) {
    var d = c.defender ? gangOf(c.defender) : null;
    if (!d && c.adversary) {
      return c.kind === 'expedition' ? adversaryName(c.adversary) + ' is what is down there'
                                     : adversaryName(c.adversary) + ' hold it';
    }
    if (!d) {
      return c.kind === 'expedition' ? 'Nobody paired with it yet'
                                     : 'Defender to be decided';
    }
    if (c.kind === 'expedition') return 'Stumbles into ' + (d.short || d.name);
    if (c.calledOn) {
      var o = gangOf(c.calledOn);
      return (o ? (o.short || o.name) : c.calledOn) + ' were called and stood down \u2014 ' +
             (d.short || d.name) + ' answer in their place';
    }
    return null;
  }

  /* ---------- what is down there ----------

     The pool an expedition can come back up with. A piece that has been
     found says who holds it; the rest are still in the dark, and the page
     does not say which tile any of them is under, because nobody knows
     until a gang walks it. */
  function profileLine(p) {
    if (!p) return null;
    var bits = [];
    if (p.range) bits.push(p.range);
    if (p.str) bits.push(p.str);
    if (p.ap) bits.push('AP' + p.ap);
    if (p.lethality != null) bits.push('L' + p.lethality);
    return bits.join('  \u00b7  ');
  }

  /* A piece held back is not held back for no reason once something
     down there is known to be carrying it. This is how the card stops
     saying the arbitrator will decide and starts saying what it takes. */
  function dropsFrom(relicId) {
    var all = state.data.adversaries || [];
    for (var i = 0; i < all.length; i++) {
      if ((all[i].prize || []).indexOf(relicId) >= 0) return all[i];
    }
    return null;
  }

  function drawRelics() {
    var host = document.getElementById('panel-archeotech');
    host.textContent = '';
    var pool = state.data.archeotech || [];

    var head = h('div', 'plan-head');
    head.appendChild(h('h2', null, 'Archeotech of the deep'));
    var found = pool.filter(function (r) { return r.holder; }).length;
    var onTable = pool.filter(function (r) { return r.roll != null; }).length;
    var kept = pool.filter(function (r) { return r.roll == null && !r.holder; }).length;
    var worth = pool.reduce(function (n, r) { return n + (r.value || 0); }, 0);
    /* The die is however many are still on the table, so nothing has to
       be told what to call it: three left is a D3, and it will say D2 the
       day somebody takes one. */
    var die = onTable > 1 ? 'D' + onTable : null;
    head.appendChild(h('p', 'plan-where',
      pool.length + ' pieces catalogued. ' +
      (found ? found + ' recovered, ' : 'None recovered yet, ') +
      (onTable ? onTable + ' still down there' +
                 (die ? ' on a ' + die : ', and only the one')
               : 'nothing left on the table') +
      (kept ? ', ' + kept + ' held back' : '') +
      (worth ? '. ' + worth + ' credits of it in all.' : '.')));
    host.appendChild(head);

    var wrap = h('section', 'relics');
    if (!pool.length) {
      host.appendChild(h('p', 'detail-empty', 'Nothing catalogued yet.'));
      return;
    }

    wrap.appendChild(h('p', 'relics-intro',
      'An expedition that wins its fight rolls' + (die ? ' a ' + die : '') +
      ' and comes back up with what the die says. The table is only what ' +
      'is left: a piece comes off it the day somebody carries it out of ' +
      'the deep, and the rest are renumbered from one, so the die shrinks ' +
      'as the deep empties and nobody rolls a dead number. It began as ' +
      'eleven pieces on 2d6 and the curve went with the renumbering \u2014 ' +
      'every piece still down there is now equally likely, and the Time ' +
      'Sink is no longer a once-a-campaign prize. A piece with no number ' +
      'against it is one the arbitrator is holding back, and it is not ' +
      'coming up on a die at all. Nothing says which holding any of it is ' +
      'under \u2014 nobody knows until somebody walks the ground.'));

    /* Three bands, because a player reading this page wants one thing
       first: what is still down there to be rolled for. After that
       comes what the arbitrator is sitting on, which is off the table
       but still in play. Everything already in somebody\u2019s hands is a
       record rather than a prospect, so it goes last. Roll order inside
       each band, and a piece with no number sorts to the back of its
       own band. */
    function band(r) {
      if (!r.holder) return r.roll == null ? 1 : 0;
      return 2;
    }
    var grid = h('div', 'relic-grid');
    pool.slice().sort(function (x, y) {
      return band(x) - band(y) || (x.roll || 99) - (y.roll || 99);
    }).forEach(function (r) {
      var held = r.holder ? gangOf(r.holder) : null;
      /* No holder and no result on the table: nobody can roll for it,
         so it is neither held nor out there to be found. */
      var shelved = !held && r.roll == null;
      var card = h('article', 'relic' + (held ? ' is-held' : '')
                              + (shelved ? ' is-aside' : ''));

      var head = h('div', 'relic-head');
      var pip = h('span', 'relic-roll' + (r.roll == null ? ' is-off' : ''),
                   r.roll == null ? '\u2014' : String(r.roll));
      pip.title = r.roll != null
        ? 'Still down there' + (die ? ', and comes up on a ' + die + ' of ' + r.roll : '')
        : held ? 'Taken. A piece comes off the table the day somebody carries it out'
               : 'Not on the table \u2014 the arbitrator\u2019s to give';
      head.appendChild(pip);
      head.appendChild(h('h4', 'relic-name', r.name));
      if (r.kind) head.appendChild(h('span', 'tag relic-kind', r.kind));
      var drop = shelved ? dropsFrom(r.id) : null;
      if (shelved) {
        var flag = h('span', 'tag relic-aside', drop ? 'Taken off it' : 'Unavailable');
        flag.title = drop
          ? 'Not on the table. This one comes off ' + drop.name + ', and the only ' +
            'way to it is through them.'
          : 'Off the table. This one is not coming up out of the ' +
            'deep: the arbitrator has it, and will say what it takes to win it.';
        head.appendChild(flag);
      }
      card.appendChild(head);

      var line = profileLine(r.profile);
      if (line) card.appendChild(h('p', 'relic-stats', line));
      if (r.profile && (r.profile.traits || []).length) {
        card.appendChild(h('p', 'relic-traits', r.profile.traits.join(', ')));
      }
      if (r.effect) card.appendChild(h('p', 'relic-effect', r.effect));

      var foot = h('div', 'relic-foot');
      var who = h('p', 'relic-who');
      if (held) {
        var sw = h('span', 'swatch');
        sw.style.background = held.color;
        who.appendChild(sw);
        who.appendChild(document.createTextNode('Held by ' + (held.short || held.name)));
        /* Who is actually carrying it. A gang can hold a piece without
           anybody having it strapped on. */
        if (r.bearer) who.appendChild(h('span', 'relic-bearer', r.bearer));
      } else if (shelved) {
        who.classList.add('is-aside');
        who.appendChild(document.createTextNode(
          drop ? 'Comes off ' + drop.name : 'Set aside \u2014 not on the table'));
      } else {
        who.classList.add('is-lost');
        who.appendChild(document.createTextNode('Still down there'));
      }
      foot.appendChild(who);

      if (r.value != null) {
        var worthEl = h('span', 'relic-value', r.value + ' cr');
        worthEl.title = 'What it adds to a gang\u2019s rating, and what it would ' +
                        'fetch. Holding it does not put credits in the stash.';
        foot.appendChild(worthEl);
      }
      card.appendChild(foot);

      grid.appendChild(card);
    });
    wrap.appendChild(grid);
    host.appendChild(wrap);

    /* What is actually holding the pieces that are not on the table.
       It is on this page rather than the slate because this is the page
       somebody reads when they want to know what is in the deep, and a
       thing that cannot be rolled for is only half an answer without
       the sheet of whatever is standing on it. */
    var advs = (state.data.adversaries || []).filter(function (a) {
      return a.roster || a.blurb || (a.prize || []).length;
    });
    if (advs.length) {
      var aw = h('section', 'relics adversaries');
      aw.appendChild(h('h3', 'relics-head', advs.length === 1
        ? 'What is down there holding it'
        : 'What is down there holding them'));
      advs.forEach(function (a) {
        var box = h('article', 'adversary');
        var ah = h('div', 'relic-head');
        ah.appendChild(h('h4', 'relic-name', a.name));
        var where = (state.data.challenges || []).filter(function (c) {
          return c.adversary === a.id;
        });
        where.forEach(function (c) {
          var t = state.byId[c.kind === 'expedition' ? c.target : c.territory];
          if (!t) return;
          var tag = h('span', 'tag relic-kind', 'Sighted in ' + displayName(t));
          tag.title = (gangOf(c.challenger) || {}).name + ' walk into it in cycle ' + c.cycle + '.';
          ah.appendChild(tag);
        });
        box.appendChild(ah);
        if (a.blurb) box.appendChild(h('p', 'relic-effect', a.blurb));
        var pieces = (a.prize || []).map(function (id) {
          var p = (state.data.archeotech || []).filter(function (x) { return x.id === id; })[0];
          return p ? p.name + (p.value != null ? ' (' + p.value + ' cr)' : '') : id;
        });
        if (pieces.length) {
          box.appendChild(h('p', 'relic-stats',
            'Carries ' + pieces.join(' and ') +
            '. Neither is on the archeotech die.'));
        }
        if (a.roster) box.appendChild(rosterFold(a, null, 'The sheet'));
        aw.appendChild(box);
      });
      host.appendChild(aw);
    }

    host.appendChild(h('p', 'hint plan-hint',
      'A piece moves to a gang by setting "holder" on it in data/campaign.json. ' +
      'Until then it reads as still down there, wherever there is.'));
  }

  /* ---------- the count, per cycle ----------

     Two numbers a gang can plan around: how many challenges they called,
     and how many games that leaves them holding dice for. Calling a fight
     and being called out are both games, so the second number counts a
     gang on either side of one.

     A challenge nobody turned up for was still called, so it counts in
     the first column and not the second: the log entry carries
     played: false and the count reads it off there rather than guessing
     from the scenario name. */
  function wasPlayed(c) {
    if ((c.status || 'open') !== 'settled') return true;   /* still to come */
    var b = c.battle ? battleOf(c.battle) : null;
    return !b || b.played !== false;
  }

  function cycleOf(c) {
    return c.cycle == null ? (state.data.campaign || {}).cycle : c.cycle;
  }

  /* Newest cycle first: the one being played is the one people are
     counting, and finished cycles stay underneath it. */
  function cyclesCalled() {
    var seen = [];
    (state.data.challenges || []).forEach(function (c) {
      var n = cycleOf(c);
      if (n != null && seen.indexOf(n) < 0) seen.push(n);
    });
    return seen.sort(function (x, y) { return y - x; });
  }

  function tallyFor(cycle) {
    var rows = {};
    function row(id) {
      if (!rows[id]) rows[id] = { id: id, called: 0, fights: 0, done: 0 };
      return rows[id];
    }
    (state.data.challenges || []).forEach(function (c) {
      if (cycleOf(c) !== cycle) return;
      row(c.challenger).called++;
      if (!wasPlayed(c)) return;
      var settled = (c.status || 'open') === 'settled';
      [c.challenger, c.defender].forEach(function (id) {
        if (!id) return;
        var r = row(id);
        r.fights++;
        if (settled) r.done++;
      });
    });
    return visibleGangs().map(function (gang) {
      var r = rows[gang.id] || { id: gang.id, called: 0, fights: 0, done: 0 };
      r.gang = gang;
      return r;
    }).sort(function (x, y) {
      return byRating(x.gang, y.gang) || (y.fights - x.fights) || (y.called - x.called);
    });
  }

  function renderTally() {
    var wrap = h('section', 'tally');
    /* Only the cycle being played. The tally answers one question — who
       still owes a game before this cycle closes — and a cycle that has
       already closed cannot answer it. What happened in an old one is in
       the log underneath, which still carries every game. */
    var now = (state.data.campaign || {}).cycle;
    var cycles = cyclesCalled();
    if (now != null) {
      cycles = cycles.filter(function (n) { return n >= now; });
    }
    if (!cycles.length) return wrap;

    cycles.forEach(function (n) {
      wrap.appendChild(h('h3', 'tally-head', 'Cycle ' + n + ' \u2014 games each gang has'));

      var table = h('table', 'tally-table');
      var head = h('tr', 'tally-row is-head');
      head.appendChild(h('th', 'tally-gang', 'Gang'));
      head.appendChild(h('th', 'tally-num', 'Called'));
      head.appendChild(h('th', 'tally-num', 'Games'));
      var thead = h('thead'); thead.appendChild(head);
      table.appendChild(thead);

      var body = h('tbody');
      tallyFor(n).forEach(function (r) {
        var tr = h('tr', 'tally-row' + (r.fights ? '' : ' is-idle'));

        var who = h('td', 'tally-gang');
        var sw = h('span', 'swatch');
        sw.style.background = r.gang.color;
        who.appendChild(sw);
        who.appendChild(document.createTextNode(r.gang.short || r.gang.name));
        tr.appendChild(who);

        tr.appendChild(h('td', 'tally-num', String(r.called)));

        /* Played out of booked, as one figure. "2/3" reads faster than
           "3 (2 played)" and keeps the column a column. */
        var left = r.fights - r.done;
        var games = h('td', 'tally-num' + (r.fights && !left ? ' is-complete' : ''),
                      r.fights ? r.done + '/' + r.fights : '0');
        if (r.fights) {
          games.title = left ? r.done + ' played, ' + left + ' still to fight'
                             : 'All ' + r.fights + ' played';
        }
        tr.appendChild(games);

        body.appendChild(tr);
      });
      table.appendChild(body);
      wrap.appendChild(table);
    });

    wrap.appendChild(h('p', 'tally-foot',
      'Called: challenges and expeditions a gang issued. Games: how many of ' +
      'the fights they are in, on either side, have actually been played. A ' +
      'declined challenge was called, but nobody played it.'));
    return wrap;
  }

  /* The log, under the phase track. Brief on purpose: when, what, who,
     and who walked away with the ground. Newest first, because the thing
     that just happened is the thing anyone is here to read.

     The territory is a button into the map rather than a name repeated,
     and it goes through displayName, so a fight in the deep is logged
     without naming a holding nobody has surveyed. */
  function logDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    if (!m) return s || '';
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return Number(m[3]) + ' ' + months[Number(m[2]) - 1];
  }

  /* One gang's record of one battle. Credits, reputation and experience
     first, then what it cost in bodies, then anything that came back with
     them. A side with nothing written down yet says so rather than
     pretending the game was bloodless. */
  /* One fighter's share of one game. The line says what they earned and
     what it cost them; why they earned it is in the tooltip, because the
     reasons are the same five phrases over and over and the numbers are
     what anybody is reading for. */
  function crewLine(f) {
    var li = h('li', 'crew' + (f.outOfAction ? ' is-down' : '') +
                     (f.died ? ' is-dead' : ''));

    var why = [];
    if (f.xpFor) why.push(f.xpFor);
    if (f.note) why.push(f.note);
    if (why.length) li.title = why.join(' ');

    var top = h('p', 'crew-head');
    top.appendChild(h('span', 'crew-name', f.fighter || 'A fighter'));
    if (f.xp != null) top.appendChild(h('span', 'crew-xp', f.xp + ' XP'));
    li.appendChild(top);

    var hurt = [];
    if (f.died) hurt.push('out of action, and dead of it');
    else if (f.outOfAction) hurt.push('out of action');
    if (f.injury) hurt.push(f.injury);
    if (hurt.length) li.appendChild(h('p', 'crew-hurt', hurt.join(', ')));
    return li;
  }

  function recordLine(r, b) {
    var row = h('div', 'log-paid');
    var side = h('span', 'log-paid-one');
    var gg = gangOf(r.gang);
    if (gg) {
      var sw = h('span', 'swatch');
      sw.style.background = gg.color;
      side.appendChild(sw);
    }
    side.appendChild(h('span', 'log-paid-who', gg ? (gg.short || gg.name) : r.gang));

    var bits = [];
    PAYOUTS.forEach(function (kind) {
      if (r[kind[0]]) {
        bits.push(r[kind[0]] + ' cr' + (kind[1] ? ' ' + kind[1] : ''));
      }
    });
    if (r.rep) bits.push((r.rep > 0 ? '+' : '') + r.rep + ' rep');
    if (r.xp) bits.push(r.xp + ' XP');
    /* A nought is a result, not a blank: a gang that came through a game
       without losing anybody wants that written down. */
    if (r.takedowns != null) bits.push(r.takedowns ? r.takedowns + ' taken out' : 'none taken out');
    /* An unnamed casualty is still a casualty and is counted as one.
       Which of them the record could not name is bookkeeping about the
       record rather than about the fight, so it stays in the data and
       off the page. */
    if (r.outOfAction != null) bits.push(r.outOfAction ? r.outOfAction + ' lost' : 'none lost');

    if (!bits.length) {
      side.appendChild(h('span', 'log-paid-none',
        b.played === false ? 'no game played' : 'nothing recorded yet'));
    } else {
      side.appendChild(h('span', 'log-paid-bits', bits.join('  \u00b7  ')));
    }
    row.appendChild(side);

    var extra = [];
    if ((r.gear || []).length) extra.push(r.gear.map(gearWords).join(', '));
    if (r.notes) extra.push(r.notes);
    if (extra.length) row.appendChild(h('p', 'log-paid-extra', extra.join(' — ')));

    if ((r.fighters || []).length) {
      var crew = h('ul', 'crew-list');
      r.fighters.forEach(function (f) { crew.appendChild(crewLine(f)); });
      row.appendChild(crew);
    }
    return row;
  }

  function renderLog() {
    var wrap = h('section', 'log');
    wrap.appendChild(h('h3', 'log-head', 'The log'));

    var rows = (state.data.battles || []).slice().reverse();
    if (!rows.length) {
      wrap.appendChild(h('p', 'hint', 'Nothing settled yet. Results land here as they are called.'));
      return wrap;
    }

    var list = h('ol', 'log-list');
    rows.forEach(function (b) {
      var row = h('li', 'log-row');
      if (b.id) row.id = 'log-' + b.id;
      var when = whenOf(b.cycle);
      var stamp = h('span', 'log-when');
      stamp.appendChild(h('span', 'log-cycle', when.cycle != null ? 'Cycle ' + when.cycle : logDate(b.date)));
      if (when.phase) stamp.appendChild(h('span', 'log-phase', when.phase));
      row.appendChild(stamp);

      var body = h('div', 'log-body');

      var what = h('p', 'log-what');
      what.appendChild(h('strong', null, b.scenario || 'Battle'));
      var t = state.byId[b.territory];
      if (t) {
        what.appendChild(document.createTextNode(' at '));
        what.appendChild(linkBtn(t.id, displayName(t)));
      }
      body.appendChild(what);

      var who = (b.participants || []).map(function (id) {
        var g = gangOf(id);
        return g ? (g.short || g.name) : id;
      }).join(' vs ');
      var w = b.winner ? gangOf(b.winner) : null;
      var outcome = w ? (w.short || w.name) + ' took it' : 'no decisive result';
      body.appendChild(h('p', 'log-who', who ? who + ' — ' + outcome : outcome));

      /* The records do not go here. They go in the empty half of the
         card, a column to a gang, because a battle has two sides and the
         loser's is worth reading too. */

      if (b.summary) body.appendChild(h('p', 'log-sum', b.summary));

      row.appendChild(body);

      var rewards = b.rewards || [];
      if (rewards.length) {
        row.classList.add('has-sides');
        var sides = h('div', 'log-sides' + (rewards.length === 1 ? ' is-one' : ''));
        rewards.forEach(function (r) { sides.appendChild(recordLine(r, b)); });
        row.appendChild(sides);
      }

      list.appendChild(row);
    });

    wrap.appendChild(list);
    return wrap;
  }

  /* ---------- the infrastructure rule ----------

     The Reach pays for being close together. A charted holding within two
     steps of its gang's stronghold — every step over ground that same gang
     holds, on the surface or in the deep — shares roads, power and water
     with it and pays 5 more a cycle than the book says. A holding with no
     unbroken run of held ground back to the stronghold at all pays 5 less:
     everything it needs is hauled in past somebody else.

     A deep cell is a holding like any other here. It opens onto whatever
     is above it, and if that is the gang's own ground then the shaft is
     part of their block and gets the five; a cell reached only across
     somebody else's territory does not.

     Between the two, three or more held steps out, it pays what the book
     says. Growing the block outwards is worth money; a holding taken on
     the far side of the sector costs money to keep.

     The stronghold is the middle of its own block and zero steps from
     itself, so it takes the bonus like anything else inside two steps. A
     gang with no stronghold has no block to measure from, and nothing it
     holds is adjusted at all.

     Worked out here rather than written into the data, because it changes
     the moment ground changes hands. data/campaign.json keeps the number
     off the territory card; this is what the gang actually collects. */
  function computeAdjust() {
    var adjust = {};
    var terr = state.data.territories || [];

    (state.data.gangs || []).forEach(function (g) {
      /* Deep ground counts, both as a holding that gets adjusted and as a
         step the walk can run over. A cell at the bottom of a shaft off
         the gang's own block shares the same roads and water as the
         territory it opens onto, and the walk out used to stop dead at
         the edge of the surface, which left every deep holding in the
         Reach paying the bare number on its card. */
      var mine = terr.filter(function (t) {
        return t.owner === g.id;
      });

      var seat = null;
      mine.forEach(function (t) { if (t.settlement && !seat) seat = t; });

      /* How many held steps each holding is from the seat. The walk runs
         all the way out, because the penalty is for ground with no run of
         held territory back to the seat at all — not for ground that is
         merely far. */
      if (!seat) return;
      var step = {};
      step[seat.id] = 0;
      var edge = [seat.id];
      for (var n = 1; edge.length; n++) {
        var next = [];
        var depth = n;
        edge.forEach(function (id) {
          ((state.byId[id] || {}).links || []).forEach(function (nid) {
            var t = state.byId[nid];
            if (!t || t.owner !== g.id) return;
            if (step[nid] != null) return;
            step[nid] = depth;
            next.push(nid);
          });
        });
        edge = next;
      }

      mine.forEach(function (t) {
        if (step[t.id] == null) { adjust[t.id] = -5; return; }
        adjust[t.id] = (step[t.id] <= 2) ? 5 : 0;
      });
    });

    return adjust;
  }

  function adjustOf(t) {
    return (state.adjust && state.adjust[t.id]) || 0;
  }

  /* What the holder actually banks for it. */
  function incomeOn(t) {
    return t.income == null ? null : t.income + adjustOf(t);
  }

  function adjustWhy(t) {
    var n = adjustOf(t);
    if (n > 0) return t.settlement ? 'the stronghold itself'
                                   : 'shares infrastructure with the stronghold';
    if (n < 0) return 'cut off from the rest of the block';
    return null;
  }

  /* "30 credits a cycle (25 + 5, shares infrastructure…)" */
  function incomeText(t) {
    var paid = incomeOn(t);
    if (paid == null) return null;
    var n = adjustOf(t);
    if (!n) return paid + ' credits a cycle';
    return paid + ' credits a cycle (' + t.income +
           (n > 0 ? ' + 5, ' : ' \u2212 5, ') + adjustWhy(t) + ')';
  }

  /* ---------- the gangs tab ---------- */

  /* What a gang draws each cycle is the income on every charted holding it
     owns. Standing boons are listed beside the holding rather than folded
     into the total, because several only pay out for the right House. */
  /* The stronghold heads the list: it is the ground the rest is measured
     from, so it reads first. The rest keep the order the map gives them. */
  function holdingsOf(g) {
    return outerTerritories().filter(function (t) {
      return t.owner === g.id;
    }).sort(function (x, y) {
      return (y.settlement ? 1 : 0) - (x.settlement ? 1 : 0);
    });
  }

  /* ---------- what a battle paid ----------

     The two missions pay separately and anything else — a concession, a
     consolation, credits that came with a discovery — is its own field, so
     a payout is read as three numbers and added up in one place. */
  var PAYOUTS = [
    ['primary', 'primary mission'],
    ['sidejob', 'side job'],
    ['credits', null]
  ];

  function payoutOf(r) {
    return (r.primary || 0) + (r.sidejob || 0) + (r.credits || 0);
  }

  /* Every model this gang has put down, across the whole campaign. */
  /* Every game the log credits this fighter with, in the order the
     battles are written. A fighter nobody has written into a record comes
     back empty, which is the ordinary case for a gang whose games have
     not been filled in. */
  /* What a gang spent this fighter on between games, oldest cycle first.
     Training pays experience; a trip to the trading post pays none and is
     here anyway, because what a fighter did with a cycle is worth reading
     back even when it did not pay. */
  function endOfCycleOf(gangId, name) {
    return (state.data.endOfCycle || []).filter(function (e) {
      return e.gang === gangId && e.fighter === name;
    }).sort(function (a, b) { return (a.cycle || 0) - (b.cycle || 0); });
  }

  function downtimeXpOf(gangId, name) {
    return endOfCycleOf(gangId, name).reduce(function (n, e) {
      return n + (e.xp || 0);
    }, 0);
  }

  function logXpOf(gangId, name) {
    var out = [];
    (state.data.battles || []).forEach(function (b) {
      (b.rewards || []).forEach(function (r) {
        if (r.gang !== gangId) return;
        (r.fighters || []).forEach(function (f) {
          if (f.fighter !== name) return;
          out.push({ battle: b, xp: f.xp || 0, xpFor: f.xpFor, note: f.note,
                     takedowns: f.takedowns || 0, objective: !!f.objective,
                     tookOut: f.tookOut || [],
                     outOfAction: f.outOfAction, injury: f.injury });
        });
      });
    });
    return out;
  }

  /* ---------- what a fighter can do right now ----------

     Active is the default and gets no badge: a roster of eleven fighters
     with nothing wrong with them should look like eleven fighters, not
     like eleven labels.

     Being carried off a floor is not by itself a status. What decides it
     is the roll afterwards: a fighter can go out of action and walk away
     active, and most of them do. A lasting injury that takes a
     characteristic off them puts them in recovery for the rest of the
     cycle; one that only marks them — Horrid Scars, a grudge against a
     house — is carried onto the next floor rather than away from it.

     Critical injury is recovery that forces the player's hand. It is not
     a separate state in the rules, but it is the only one with a clock
     on it: a doctor before the cycle turns, or the fighter is gone. It
     gets its own badge because missing it costs somebody a fighter.

     Recovery runs to the end of the cycle it was taken in and no
     further, and three things end it early: a doctor, a declared full
     recovery, or turning up to another game, which is its own proof. */
  var RECOVERY_INJURY = ['Enfeebled', 'Eye Injury', 'Hand Injury', 'Head Injury',
                         'Hobbled', 'Spinal', 'Chest', 'Grievous wound',
                         'In recovery'];
  var CLEARS_RECOVERY = ['To the doc', 'Medical escort', 'Full recovery',
                         'Bionics fitted', 'Ransomed'];

  function conditionOf(injury) {
    if (!injury) return null;
    if (injury === 'Captured') return { key: 'captured', label: 'Captured' };
    if (injury.indexOf('Critical injury') === 0) {
      return { key: 'critical', label: 'Critical injury' };
    }
    var hit = RECOVERY_INJURY.some(function (k) { return injury.indexOf(k) === 0; });
    return hit ? { key: 'recovery', label: 'In recovery' } : null;
  }

  function fighterCondition(gangId, name) {
    if ((state.data.fallen || []).some(function (f) {
      return f.gang === gangId && f.fighter === name;
    })) return { key: 'dead', label: 'Dead', why: 'On the memorial.' };

    var now = (state.data.campaign || {}).cycle || 0;
    var ev = [];
    (state.data.battles || []).forEach(function (b, i) {
      (b.rewards || []).forEach(function (r) {
        if (r.gang !== gangId) return;
        (r.fighters || []).forEach(function (f) {
          if (f.fighter !== name) return;
          ev.push({ cycle: b.cycle || 0, ord: i, battle: b, injury: f.injury });
        });
      });
    });
    (state.data.endOfCycle || []).forEach(function (e, i) {
      if (e.gang !== gangId || e.fighter !== name) return;
      ev.push({ cycle: e.cycle || 0, ord: 10000 + i, act: e });
    });
    ev.sort(function (a, b) { return (a.cycle - b.cycle) || (a.ord - b.ord); });

    var out = null;
    ev.forEach(function (e) {
      if (e.cycle < now) out = null;
      if (e.battle) {
        /* Turning up is proof of being fit to. */
        out = null;
        var c = conditionOf(e.injury);
        if (c) out = { key: c.key, label: c.label, at: e.cycle,
                       why: e.injury + ', out of ' + battleName(e.battle) + '.' };
        return;
      }
      var a = e.act.action || '';
      if (a.indexOf('Died') === 0) {
        out = { key: 'dead', label: 'Dead', at: e.cycle, why: a + '.' };
        return;
      }
      if (CLEARS_RECOVERY.some(function (k) { return a.indexOf(k) === 0; })) {
        /* A doctor settles the critical injury — the fighter is not
           lost — but settling it is not the same as being fit. A
           declared full recovery clears everything. A trip to the doc
           clears only the clock: what the fighter comes off the slab
           with is whatever the entry records, and if that is a lasting
           injury that costs them a characteristic then they are still
           in recovery, stabilised rather than recovered. */
        var after = conditionOf(e.act.injury);
        out = after
          ? { key: after.key, label: after.label, at: e.cycle,
              why: e.act.injury + ', off the doctor’s table.' }
          : null;
        return;
      }
      if (a.indexOf('In recovery') === 0) {
        out = { key: 'recovery', label: 'In recovery', at: e.cycle,
                why: 'Took no end-of-cycle action in cycle ' + e.cycle + '.' };
      }
    });
    /* Recovery runs to the end of the cycle it was taken in, so a cycle
       that has closed takes its invalids with it: a fighter whose last
       word on the subject is a cycle old walks into this one fit, with
       no entry needed to say so. The characteristic a lasting injury
       cost them does not come back — that is read off the injury
       itself and is permanent — only the badge goes. Death and
       capture have no clock on them and are left where they are. */
    if (out && out.key === 'recovery' && out.at < now) out = null;
    return out;
  }

  /* Taking down somebody the Reach is already afraid of is worth more
     than taking down a stranger, so a takedown of a fighter who stood
     in the board\u2019s top three at the time pays twice.

     At the time is the point of it. A scalp is worth what the victim
     walked in with, counted off the log up to but not including that
     game: a name that climbs or falls afterwards does not reach back
     and change what somebody already did, and a fighter who makes
     their name in the same game they are carried out of was nobody to
     be afraid of when the shot was taken.

     The standing is read off base renown, the plain four-part formula
     with no doubling in it, so the rule cannot feed itself: who is in
     the top three never depends on who has been paid for reaching it.

     Only a takedown with a name against it can pay double. Most lines
     in the log say how many a fighter put out and not who, and those
     go on paying the flat rate; tookOut on a fighter\u2019s battle line is
     how a victim gets named, and it may name some of a night\u2019s work
     and not all of it. */
  var topThreeCache = null;

  function topThreeByBattle() {
    if (topThreeCache) return topThreeCache;
    var honoursAt = {};
    (state.data.honours || []).forEach(function (o) {
      (honoursAt[o.battle] = honoursAt[o.battle] || []).push(o);
    });
    var acc = {};
    function cell(k) {
      return acc[k] || (acc[k] = { fought: 0, kills: 0, hurt: 0, honours: 0, games: 0 });
    }
    topThreeCache = (state.data.battles || []).map(function (b) {
      /* Read off before this game is folded in, because what a scalp is
         worth is what the victim walked in with. A fighter who makes
         their name in the same game they are carried out of was not
         somebody to be afraid of when the shot was taken. */
      var set = standing(acc);
      (b.rewards || []).forEach(function (r) {
        (r.fighters || []).forEach(function (f) {
          var a = cell(r.gang + '|' + f.fighter);
          a.fought += (f.xp || 0) - (f.objective ? 1 : 0);
          a.kills += f.takedowns || 0;
          if (f.injury) a.hurt += 1;
          a.games += 1;
        });
      });
      (honoursAt[b.id] || []).forEach(function (o) {
        cell(o.gang + '|' + o.fighter).honours += 1;
      });
      return set;
    });
    return topThreeCache;
  }

  /* The three names at the top of the board, off whatever has been
     counted so far. The same order the board itself uses, so the two
     cannot drift apart. */
  function standing(acc) {
    var set = {};
    Object.keys(acc).map(function (k) {
      var a = acc[k];
      return { key: k, name: k.split('|')[1], kills: a.kills, games: a.games,
               renown: a.fought * RENOWN.xp + a.kills * RENOWN.takedown +
                       a.hurt * RENOWN.scar + a.honours * RENOWN.honour };
    }).filter(function (row) { return row.renown > 0; })
      .sort(function (x, y) {
        return (y.renown - x.renown) || (y.kills - x.kills) ||
               (x.games - y.games) || x.name.localeCompare(y.name);
      })
      .slice(0, 3).forEach(function (row) { set[row.key] = true; });
    return set;
  }

  /* Which of a night\u2019s named scalps were off the top three. The victim\u2019s
     gang is whichever side of the battle the taker was not on. */
  function fearedIn(gangId, battle, tookOut) {
    var names = tookOut || [];
    if (!names.length || !battle) return [];
    var i = (state.data.battles || []).indexOf(battle);
    if (i < 0) return [];
    var top = topThreeByBattle()[i] || {};
    var foes = (battle.participants || []).filter(function (g) { return g !== gangId; });
    return names.filter(function (n) {
      return foes.some(function (g) { return top[g + '|' + n]; });
    });
  }
  /* The four things renown is made of, for one fighter. The Heroes board
     and the roster card both read this, so neither can drift away from
     the other, and the weights live in RENOWN in one place. */
  function renownParts(gangId, name) {
    var p = { earned: 0, parked: 0, kills: 0, hurt: [], honours: [], feared: [] };
    logXpOf(gangId, name).forEach(function (g) {
      p.earned += g.xp || 0;
      if (g.objective) p.parked += 1;
      p.kills += g.takedowns || 0;
      if (g.injury) p.hurt.push(g.injury);
      p.feared = p.feared.concat(fearedIn(gangId, g.battle, g.tookOut));
    });
    (state.data.honours || []).forEach(function (o) {
      if (o.gang === gangId && o.fighter === name) p.honours.push(o);
    });
    p.fought = p.earned - p.parked;
    return p;
  }

  function renownFrom(p) {
    return p.fought * RENOWN.xp +
           p.kills * RENOWN.takedown +
           /* The second half of a top-three scalp. The first half is in
              the takedown above, which every takedown gets. */
           (p.feared || []).length * RENOWN.takedown +
           p.hurt.length * RENOWN.scar +
           p.honours.length * RENOWN.honour;
  }

  /* The working, in words, for the chip's tooltip and the board's line. */
  function renownWorking(p) {
    var parts = [];
    if (p.fought) {
      parts.push(p.fought + ' XP' + (p.parked ? ' of ' + p.earned : ''));
    }
    if (p.kills) {
      parts.push((p.kills * RENOWN.takedown) + ' for ' + p.kills + ' taken out');
    }
    if ((p.feared || []).length) {
      parts.push((p.feared.length * RENOWN.takedown) + ' again for ' +
                 p.feared.join(', ') + ', off the top three');
    }
    if (p.hurt.length) {
      parts.push((p.hurt.length * RENOWN.scar) + ' for ' + p.hurt.length +
                 (p.hurt.length === 1 ? ' scar' : ' scars'));
    }
    if (p.honours.length) {
      parts.push((p.honours.length * RENOWN.honour) + ' for ' + p.honours.length +
                 (p.honours.length === 1 ? ' honour' : ' honours'));
    }
    return parts;
  }

  /* What a lasting injury does to a statline.

     The words on the battle record are the ones off the injury table \u2014
     'Enfeebled (-1 Toughness)' \u2014 so the modifier is read back out of
     that rather than kept in a second list that could come to disagree
     with it. An injury with no characteristic in its name, Horrid Scars
     or Hatred, moves nothing and is passed over here.

     A roster's stats are what the fighter started with plus whatever
     they have advanced into: the sheet is never written down already
     wounded. So the card can show both \u2014 the number as it stands, and
     what it was before somebody broke it. */
  var STAT_SLOT = {
    movement: 0, 'weapon skill': 1, 'ballistic skill': 2, strength: 3,
    toughness: 4, wounds: 5, initiative: 6, attacks: 7, save: 8,
    leadership: 9, cool: 10, willpower: 11, intelligence: 12
  };

  /* A stat written with a plus is rolled against, and a 3+ fighter is
     better than a 4+ one, so an advance walks it down and a penalty walks
     it up. Everything else is counted up and moves the obvious way. The
     plus is already in the statline, so the rule reads it off the value
     rather than keeping a second list of which columns are which. */
  function isTargetStat(value) {
    return String(value).indexOf("+") !== -1;
  }

  /* Both places a lasting injury can come from: off a floor, which is
     the battle record, and off a doctor's table, which is a downtime
     action. The words are the same either way and so is the arithmetic,
     so the two lists are read as one. */
  function injuryMods(gangId, name) {
    var out = {};
    logXpOf(gangId, name).concat(endOfCycleOf(gangId, name)).forEach(function (g) {
      if (!g.injury) return;
      var m = /\(\s*([+-]\d+)\s+([A-Za-z ]+?)\s*\)/.exec(g.injury);
      if (!m) return;
      var slot = STAT_SLOT[m[2].toLowerCase()];
      if (slot == null) return;
      if (!out[slot]) out[slot] = [];
      out[slot].push({ by: parseInt(m[1], 10), why: g.injury });
    });
    return out;
  }

  /* 4\" and 3+ are numbers with punctuation stuck to them, so the number
     comes out, moves, and goes back in the shape it was written in. */
  function shiftStat(value, by, isTarget) {
    var s = String(value);
    var m = /-?\d+/.exec(s);
    if (!m) return null;
    var n = parseInt(m[0], 10) + (isTarget ? -by : by);
    if (n < (isTarget ? 2 : 0)) n = isTarget ? 2 : 0;
    return s.slice(0, m.index) + n + s.slice(m.index + m[0].length);
  }

  function takedownsOf(gang) {
    return (state.data.battles || []).reduce(function (n, b) {
      return n + (b.rewards || []).reduce(function (m, r) {
        return m + (r.gang === gang.id ? (r.takedowns || 0) : 0);
      }, 0);
    }, 0);
  }

  /* ---------- the stash ----------

     A gang's stash is not a number in the data. It is every line of money
     that has ever reached them, added up: what each battle paid out, plus
     anything in campaign.ledger that did not come out of a fight. The
     battle rewards are read straight off the battles, so the same credits
     are never written down twice and the total cannot drift away from the
     history that explains it. */
  function stashLines(gang) {
    var out = [];

    (state.data.battles || []).forEach(function (b) {
      (b.rewards || []).forEach(function (r) {
        if (r.gang !== gang.id) return;
        PAYOUTS.forEach(function (kind) {
          var n = r[kind[0]];
          if (!n) return;
          out.push({
            cycle: b.cycle,
            date: b.date,
            amount: n,
            what: kind[1],
            battle: b.id
          });
        });
      });
    });

    (state.data.ledger || []).forEach(function (e) {
      if (e.gang !== gang.id) return;
      out.push({ date: e.date, amount: e.amount || 0, what: e.what, cycle: e.cycle });
    });

    /* Latest cycle first. The calendar date is only a tie-break inside a
       cycle, and a line with neither sits with the oldest rather than
       jumping the queue. */
    return out.sort(function (x, y) {
      return ((y.cycle || 0) - (x.cycle || 0)) ||
             String(y.date || '').localeCompare(String(x.date || ''));
    });
  }

  function stashOf(gang) {
    return stashLines(gang).reduce(function (n, e) { return n + (e.amount || 0); }, 0);
  }

  function stashFold(gang) {
    var lines = stashLines(gang);
    var box = h('details', 'fold is-ledger');
    var total = stashOf(gang);
    box.appendChild(h('summary', 'fold-summary',
      'Stash \u2014 ' + total + ' credits' +
      (lines.length ? ' from ' + lines.length +
        (lines.length === 1 ? ' entry' : ' entries') : ', nothing banked yet')));

    var body = h('div', 'fold-body');
    if (!lines.length) {
      body.appendChild(h('p', 'fold-note', 'Nothing has reached them yet.'));
      box.appendChild(body);
      return box;
    }

    var tbl = h('table', 'ledger-table');
    var head = h('tr');
    ['When', 'Where from', 'In'].forEach(function (k) { head.appendChild(h('th', null, k)); });
    var thead = h('thead'); thead.appendChild(head);
    var tb = h('tbody');
    lines.forEach(function (e) {
      var tr = h('tr');

      var when = whenOf(e.cycle);
      var td1 = h('td', 'led-when');
      td1.appendChild(h('span', 'led-cycle', when.cycle != null ? 'Cycle ' + when.cycle : '\u2013'));
      if (when.phase) td1.appendChild(h('span', 'led-phase', when.phase));
      tr.appendChild(td1);

      /* A payout points back at the game it came out of; anything else is
         just the line somebody wrote down. */
      var td2 = h('td', 'led-what');
      var b = e.battle ? battleOf(e.battle) : null;
      if (b) {
        td2.appendChild(logLink(b));
        if (e.what) td2.appendChild(h('span', 'led-part', e.what));
      } else {
        td2.appendChild(document.createTextNode(e.what || '\u2013'));
      }
      tr.appendChild(td2);
      tr.appendChild(h('td', 'led-amt' + (e.amount < 0 ? ' is-out' : ''),
        (e.amount > 0 ? '+' : '') + e.amount));
      tb.appendChild(tr);
    });
    var foot = h('tr', 'led-total');
    foot.appendChild(h('td', 'led-when', ''));
    foot.appendChild(h('td', 'led-what', 'Stash'));
    foot.appendChild(h('td', 'led-amt', String(total)));
    var tfoot = h('tfoot'); tfoot.appendChild(foot);
    tbl.appendChild(thead); tbl.appendChild(tb); tbl.appendChild(tfoot);
    body.appendChild(tbl);
    box.appendChild(body);
    return box;
  }

  /* ---------- the lockup ----------

     Everything a gang owns that is not money, worked out exactly the way
     the stash is: from the lines that each say where one thing came from.
     A battle that paid out kit says so on its reward; anything else is a
     ledger line; and an item strapped onto a fighter leaves again with a
     negative count. So the lockup is what is spare rather than what the
     gang owns in total, and a fighter's own wargear stays the one place
     their kit is written down.

     An archeotech line names the piece instead of repeating it. The name
     and the holder live on the piece, so both are read off it here. */
  function relicOf(id) {
    var all = state.data.archeotech || [];
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  /* One gear line in the words the log wants: a name, a count when there
     is more than one of it, and which way it went if it went out. */
  function gearWords(g) {
    var relic = g.piece ? relicOf(g.piece) : null;
    var name = relic ? relic.name : g.item;
    var n = g.qty == null ? 1 : g.qty;
    if (n < 0) return name + (n < -1 ? ' \u00d7' + (-n) : '') + ' given up';
    return name + (n > 1 ? ' \u00d7' + n : '');
  }

  function lockupLines(gang) {
    var out = [];

    function take(src, g) {
      var relic = g.piece ? relicOf(g.piece) : null;
      if (g.piece && !relic) return;
      /* A piece somebody is carrying is not in the lockup. The archeotech
         tab names the bearer, and that is the one place it has to be
         written down: strapping it on takes it off this list by itself,
         so nobody has to remember to write a second line taking it out. */
      if (relic && relic.bearer) return;
      /* And a piece belongs to whoever holds it now. The gang that found
         it keeps the line in its log either way: selling it on takes it
         off their shelf and puts it on the buyer's, off the one field
         that says who has it. */
      if (relic && relic.holder !== gang.id) return;
      out.push({
        key: g.piece ? 'piece:' + g.piece : 'item:' + g.item,
        name: relic ? relic.name : g.item,
        relic: relic,
        /* A piece is worth what the piece says; ordinary kit is worth
           what the line that brought it in says, because the same thing
           can be picked up off the dead one week and bought the next. */
        value: relic ? relic.value : g.value,
        qty: g.qty == null ? 1 : g.qty,
        note: g.note,
        cycle: src.cycle,
        date: src.date,
        what: src.what,
        battle: src.battle
      });
    }

    (state.data.battles || []).forEach(function (b) {
      (b.rewards || []).forEach(function (r) {
        if (r.gang !== gang.id) return;
        (r.gear || []).forEach(function (g) {
          take({ cycle: b.cycle, date: b.date, battle: b.id }, g);
        });
      });
    });

    (state.data.ledger || []).forEach(function (e) {
      if (e.gang !== gang.id) return;
      (e.gear || []).forEach(function (g) {
        take({ cycle: e.cycle, date: e.date, what: e.what }, g);
      });
    });

    return out;
  }

  /* One row per thing, with the lines that got it there kept alongside,
     so a count can always be read back to where it came from. Something
     that has all gone out again nets to nothing and drops off the list
     rather than sitting there at zero. */
  function lockupOf(gang) {
    var order = [];
    var by = {};
    lockupLines(gang).forEach(function (l) {
      if (!by[l.key]) {
        by[l.key] = { name: l.name, relic: l.relic, value: null, qty: 0, from: [] };
        order.push(l.key);
      }
      if (l.value != null) by[l.key].value = l.value;
      by[l.key].qty += l.qty;
      by[l.key].from.push(l);
    });
    return order.map(function (k) { return by[k]; })
                .filter(function (r) { return r.qty > 0; });
  }

  /* A gang with nothing in the lockup gets no fold at all: an empty one
     would say less than the silence does. */
  function lockupFold(gang) {
    var rows = lockupOf(gang);
    if (!rows.length) return null;

    var things = rows.reduce(function (n, r) { return n + r.qty; }, 0);
    /* Worth, not money: it is what the lockup would fetch, and it stays
       out of the stash because nobody has sold any of it. */
    var worth = rows.reduce(function (n, r) {
      return n + (r.value || 0) * r.qty;
    }, 0);
    var box = h('details', 'fold is-lockup');
    box.appendChild(h('summary', 'fold-summary',
      'Lockup \u2014 ' + things + (things === 1 ? ' thing' : ' things') +
      ' across ' + rows.length + (rows.length === 1 ? ' line' : ' lines') +
      (worth ? ', worth ' + worth + ' credits' : '')));

    var body = h('div', 'fold-body');
    var list = h('ul', 'lockup-list');
    rows.forEach(function (r) {
      var li = h('li', 'lockup' + (r.relic ? ' is-relic' : ''));
      var head = h('p', 'lockup-head');
      head.appendChild(h('span', 'lockup-name', r.name));
      if (r.qty > 1) head.appendChild(h('span', 'lockup-qty', '\u00d7' + r.qty));
      if (r.relic) head.appendChild(h('span', 'lockup-tag', 'Archeotech'));
      if (r.value != null) {
        head.appendChild(h('span', 'lockup-worth',
          (r.qty > 1 ? r.value * r.qty + ' cr' : r.value + ' cr')));
      }
      li.appendChild(head);

      var from = h('ul', 'lockup-from');
      r.from.forEach(function (l) {
        var line = h('li', 'lockup-line' + (l.qty < 0 ? ' is-out' : ''));
        var b = l.battle ? battleOf(l.battle) : null;
        if (b) line.appendChild(logLink(b));
        else line.appendChild(h('span', 'lockup-what', l.what || '\u2013'));
        if (l.note) line.appendChild(h('span', 'lockup-note', l.note));
        line.appendChild(h('span', 'lockup-amt', (l.qty > 0 ? '+' : '') + l.qty));
        from.appendChild(line);
      });
      li.appendChild(from);
      list.appendChild(li);
    });
    body.appendChild(list);
    box.appendChild(body);
    return box;
  }

  /* ---------- reputation ----------

     Reputation is not a number in the data either. Every gang starts the
     campaign on one, battles pay more, and a holding with a standing pays
     for exactly as long as it is held — so losing the ground loses the
     reputation with it, without anyone having to remember to take it off
     again. */
  function repLines(gang) {
    var out = [{ what: 'Starting reputation', amount: BASE_REP }];

    (state.data.battles || []).forEach(function (b) {
      (b.rewards || []).forEach(function (r) {
        if (r.gang !== gang.id || !r.rep) return;
        var t = b.territory ? state.byId[b.territory] : null;
        out.push({
          date: b.date,
          cycle: b.cycle,
          battle: b.id,
          amount: r.rep,
          what: (b.scenario || 'Battle') + (t ? ' \u2014 ' + displayName(t) : '')
        });
      });
    });

    holdingsOf(gang).concat(surveyedDeepOf(gang)).forEach(function (t) {
      if (!t.rep) return;
      out.push({ amount: t.rep, what: displayName(t) + ', while it is held', held: true });
    });

    /* Ground is not the only thing that carries a standing name. A piece
       of archeotech can pay its holder a point for as long as they have
       it, and the Archaeotoaster pays nothing else at all: it is the
       whole of what the thing is worth. It moves with the piece, so it
       is read off the holder rather than written into the gang. */
    (state.data.archeotech || []).forEach(function (p) {
      if (p.holder !== gang.id || !p.rep) return;
      out.push({ amount: p.rep, what: p.name + ', while they have it', held: true });
    });

    return out;
  }

  function repOf(gang) {
    return repLines(gang).reduce(function (n, e) { return n + (e.amount || 0); }, 0);
  }

  /* ---------- the reputation fold ----------

     Reputation is the one figure on a gang card nobody can check by
     looking at it. A stash has a ledger behind it and a rating has a
     roster; a standing is worked out from the whole log and three
     different kinds of thing at once, and the card shows the answer
     without the working. So it gets the same treatment the stash got:
     one row per point, and a player can argue with any of them.

     Standing rows come first because they are the ones that can go. A
     point off a game is banked and nobody takes it back; a point off
     ground or off a piece of archeotech is paid for exactly as long as
     the gang holds the thing, and the row says so rather than leaving
     a player to find out when the number drops. */
  function repFold(gang) {
    var lines = repLines(gang);
    var total = repOf(gang);

    var box = h('details', 'fold is-ledger');
    box.appendChild(h('summary', 'fold-summary',
      'Reputation \u2014 ' + total + (total === 1 ? ' point' : ' points') +
      ', worth ' + (total * REP_RATE) + ' credits a cycle'));

    var body = h('div', 'fold-body');
    var tbl = h('table', 'ledger-table');
    var head = h('tr');
    ['When', 'What for', 'Rep'].forEach(function (k) { head.appendChild(h('th', null, k)); });
    var thead = h('thead'); thead.appendChild(head);
    var tb = h('tbody');

    /* Standing first, then what has been banked, newest cycle first the
       way the stash reads, and the point everybody opened on last. */
    var standing = lines.filter(function (e) { return e.held; });
    var banked = lines.filter(function (e) { return !e.held && e.battle; })
      .sort(function (x, y) {
        return ((y.cycle || 0) - (x.cycle || 0)) ||
               String(y.date || '').localeCompare(String(x.date || ''));
      });
    var opening = lines.filter(function (e) { return !e.held && !e.battle; });

    standing.concat(banked).concat(opening).forEach(function (e) {
      var tr = h('tr');

      var td1 = h('td', 'led-when');
      if (e.held) {
        td1.appendChild(h('span', 'led-cycle', 'Standing'));
        td1.appendChild(h('span', 'led-phase', 'while it is theirs'));
      } else {
        var when = whenOf(e.cycle);
        td1.appendChild(h('span', 'led-cycle',
          when.cycle != null ? 'Cycle ' + when.cycle : '\u2013'));
        if (when.phase) td1.appendChild(h('span', 'led-phase', when.phase));
      }
      tr.appendChild(td1);

      /* A battle points back at itself. The link already says which
         scenario and which ground, so the line is not written twice. */
      var td2 = h('td', 'led-what');
      var b = e.battle ? battleOf(e.battle) : null;
      if (b) td2.appendChild(logLink(b));
      else td2.appendChild(document.createTextNode(e.what || '\u2013'));
      tr.appendChild(td2);

      tr.appendChild(h('td', 'led-amt' + (e.amount < 0 ? ' is-out' : ''),
        (e.amount > 0 ? '+' : '') + e.amount));
      tb.appendChild(tr);
    });

    var foot = h('tr', 'led-total');
    foot.appendChild(h('td', 'led-when', ''));
    foot.appendChild(h('td', 'led-what', 'Reputation'));
    foot.appendChild(h('td', 'led-amt', String(total)));
    var tfoot = h('tfoot'); tfoot.appendChild(foot);
    tbl.appendChild(thead); tbl.appendChild(tb); tbl.appendChild(tfoot);
    body.appendChild(tbl);

    body.appendChild(h('p', 'fold-note',
      'Nothing in the data stores a reputation total: this table is where ' +
      'the number on the card comes from. A point off a game is banked and ' +
      'stays. A point off ground or off a piece of archeotech is paid for as ' +
      'long as the gang holds the thing and goes the day they lose it, which ' +
      'is why those rows are at the top. Every point is worth ' + REP_RATE +
      ' credits a cycle on top of what the ground pays.'));

    box.appendChild(body);
    return box;
  }


  /* A walked holding in the deep pays like any other, infrastructure
     adjustment included: a cell that opens onto the gang's own block
     shares its roads and water the same way a surface holding does. */
  function surveyedDeepOf(g) {
    return (state.data.territories || []).filter(function (t) {
      return t.owner === g.id && t.section === 'inner' && t.surveyed;
    });
  }

  /* Ground is not the only thing that pays. A gang draws ten credits a
     cycle for every point of reputation it carries, which is why a gang
     sitting on two holdings and a name can out-earn one sitting on four
     and nothing. It is kept apart from the holdings because it is not a
     holding: it moves the moment the Reach changes its mind. */
  var REP_RATE = 10;

  function groundIncomeOf(g) {
    return holdingsOf(g).concat(surveyedDeepOf(g)).reduce(function (n, t) {
      return n + (incomeOn(t) || 0);
    }, 0);
  }

  function repIncomeOf(g) {
    return repOf(g) * REP_RATE;
  }

  /* What a gang owes this cycle and cannot spend. An obligation runs
     between two cycles and pays itself off when the last one passes,
     so nobody has to remember to take it off the card. */
  function obligationsOf(g) {
    var now = (state.data.campaign || {}).cycle || 0;
    return (g.obligations || []).filter(function (o) {
      return now >= (o.from || 0) && now <= (o.to == null ? Infinity : o.to);
    });
  }

  function owedOf(g) {
    return obligationsOf(g).reduce(function (n, o) { return n + (o.amount || 0); }, 0);
  }

  /* Income is what a gang actually has to spend at the end of a cycle,
     which is what the ground and the standing pay less what it owes.
     A gang servicing a debt is poorer than one that is not, and the
     number in the corner is the one a player plans against, so the
     debt comes off it rather than sitting in a footnote. */
  function incomeOf(g) {
    return groundIncomeOf(g) + repIncomeOf(g) - owedOf(g);
  }

  function deepHoldingsOf(g) {
    return (state.data.territories || []).filter(function (t) {
      return t.owner === g.id && t.section === 'inner';
    });
  }

  /* ---------- the triumphs ----------

     Five things the Reach will remember a gang for when the last
     cycle closes. Not one of them is a number anybody writes down:
     each is read off the record the same way the standings are, so
     the table cannot drift away from the history underneath it.

     A tie goes to the richer gang, and wealth here is everything a
     gang owns \u2014 the credits in hand, the credit value of every
     model on the sheet, and whatever is still in the lockup. */

  function lockupWorthOf(g) {
    return lockupOf(g).reduce(function (n, r) {
      return n + (r.value || 0) * r.qty;
    }, 0);
  }

  function wealthOf(g) {
    return stashOf(g) + (g.rating || 0) + lockupWorthOf(g);
  }

  /* Ground is ground. A deep holding counts the same as a charted
     block, because holding it is the same job. */
  function groundHeldOf(g) {
    return holdingsOf(g).length + deepHoldingsOf(g).length;
  }

  function gamesOf(g) {
    return (state.data.battles || []).filter(function (b) {
      return b.played !== false && (b.participants || []).indexOf(g.id) >= 0;
    }).length;
  }

  var TRIUMPHS = [
    { id: 'dominator', name: 'Dominator', what: 'Most territories held',
      score: groundHeldOf,
      blurb: 'Every piece of ground a gang owns at the end, charted block and deep holding alike.' },
    { id: 'slaughterer', name: 'Slaughterer', what: 'Most enemies taken out of action',
      score: takedownsOf,
      blurb: 'Read straight off the battle records, so it counts what the other side lost and not what it cost to put them there.' },
    { id: 'creditor', name: 'Creditor', what: 'Highest wealth',
      score: wealthOf,
      blurb: 'Credits in the stash, the credit value of every model on the sheet, and whatever is still sitting in the lockup. Spending it on fighters does not make a gang poorer.' },
    { id: 'warmonger', name: 'Warmonger', what: 'Most battles fought',
      score: gamesOf,
      blurb: 'Games played, won or lost. Turning up is the whole of it.' },
    { id: 'powerbroker', name: 'Powerbroker', what: 'Highest reputation',
      score: repOf,
      blurb: 'What the Reach thinks of a gang, which moves with the ground held as much as with the games won.' }
  ];

  function triumphRows(t) {
    return visibleGangs().map(function (g) {
      return { gang: g, score: t.score(g), wealth: wealthOf(g) };
    }).sort(function (a, b) {
      return (b.score - a.score) ||
             (b.wealth - a.wealth) ||
             (a.gang.name || '').localeCompare(b.gang.name || '');
    });
  }

  function triumphCard(t) {
    var rows = triumphRows(t);
    var top = rows.length ? rows[0].score : 0;
    var card = h('article', 'card triumph');
    card.appendChild(h('h2', null, t.name));
    card.appendChild(h('p', 'triumph-what', t.what));

    var table = h('table', 'tally-table');
    var body = h('tbody');
    rows.forEach(function (r, n) {
      var lead = n === 0 && top > 0;
      var tr = h('tr', 'tally-row' + (lead ? ' is-lead' : '') +
                       (r.score ? '' : ' is-idle'));

      var who = h('td', 'tally-gang');
      var sw = h('span', 'swatch');
      sw.style.background = r.gang.color;
      who.appendChild(sw);
      who.appendChild(h('span', null, r.gang.short || r.gang.name));
      tr.appendChild(who);

      var track = h('td', 'triumph-track');
      var rail = h('div', 'triumph-rail');
      var fill = h('div', 'triumph-fill');
      fill.style.width = (top > 0 ? Math.round((r.score / top) * 100) : 0) + '%';
      fill.style.background = r.gang.color;
      rail.appendChild(fill);
      track.appendChild(rail);
      tr.appendChild(track);

      tr.appendChild(h('td', 'tally-num' + (lead ? ' is-complete' : ''),
                       String(r.score)));
      body.appendChild(tr);
    });
    table.appendChild(body);
    card.appendChild(table);

    var foot = t.blurb;
    if (rows.length > 1 && top > 0 && rows[1].score === top) {
      foot += ' Level on ' + top + ' tonight, and the triumph sits with ' +
              (rows[0].gang.short || rows[0].gang.name) +
              ' on the tie-break: the richer gang takes it.';
    }
    card.appendChild(h('p', 'tally-foot', foot));
    return card;
  }

  function drawTriumphs() {
    var host = document.getElementById('panel-triumphs');
    host.textContent = '';

    var c = state.data.campaign || {};
    var head = h('div', 'plan-head');
    head.appendChild(h('h2', null, 'Triumphs of the Reach'));
    head.appendChild(h('p', 'plan-where',
      'Five titles, awarded once, when the last cycle closes \u2014 and ' +
      'the Reach is on cycle ' + (c.cycle != null ? c.cycle : '?') + ' of ' +
      totalCycles() + '. Nothing below is won yet; it is where every gang ' +
      'stands tonight, read off the same record as everything else on ' +
      'this site. Two gangs level on a title means the richer of them ' +
      'takes it, counting credits in hand, models on the table and the ' +
      'lockup together.'));
    host.appendChild(head);

    var grid = h('div', 'relic-grid triumph-grid');
    TRIUMPHS.forEach(function (t) { grid.appendChild(triumphCard(t)); });
    host.appendChild(grid);
  }

  /* ---------- the memorial ----------

     Everybody who is not coming back, newest death first. The dead
     leave the roster, because a roster is who a gang can field, and
     until now a gang card's closing line was the only place any of
     them were written down. The cause of death comes off the fallen
     record, which is the one thing about a fighter that cannot be
     derived. Everything else here is: the games are the battle entries
     that still name them, and the experience, the takedowns and the
     renown are counted off those exactly as the Heroes board counts
     them, so the two pages cannot disagree about the same fighter. */
  function graveRows() {
    var rows = (state.data.fallen || []).map(function (f, i) {
      var p = renownParts(f.gang, f.fighter);
      return {
        fallen: f,
        gang: gangOf(f.gang),
        games: logXpOf(f.gang, f.fighter).length,
        xp: p.earned + downtimeXpOf(f.gang, f.fighter),
        kills: p.kills,
        renown: renownFrom(p),
        honours: p.honours,
        order: i
      };
    });
    /* Newest first. Two in the same cycle keep the order the record was
       written in, reversed, because that is the order they were added. */
    return rows.sort(function (a, b) {
      return ((b.fallen.cycle || 0) - (a.fallen.cycle || 0)) || (b.order - a.order);
    });
  }

  function drawMemorial() {
    var host = document.getElementById('panel-memorial');
    host.textContent = '';
    host.appendChild(h('h2', 'panel-title', 'The Memorial'));

    var rows = graveRows();
    if (!rows.length) {
      host.appendChild(h('p', 'detail-empty',
        'Nobody has been killed yet. The page fills itself when somebody is.'));
      return;
    }

    var seen = {};
    rows.forEach(function (r) { seen[r.fallen.gang] = 1; });
    var gangs = Object.keys(seen).length;
    host.appendChild(h('p', 'panel-sub',
      (rows.length === 1 ? 'One fighter' : rows.length + ' fighters') +
      ' who are not coming back, out of ' +
      (gangs === 1 ? 'one gang' : gangs + ' gangs') + ', newest first. A dead ' +
      'fighter comes off the roster, because a roster is who a gang can ' +
      'field \u2014 so this is the one page they stay on. What each of them ' +
      'did is counted off the log, which still names them.'));

    var list = h('ol', 'grave-list');
    rows.forEach(function (r) {
      var f = r.fallen;
      var li = h('li', 'grave');

      var name = h('p', 'grave-name');
      if (r.gang) {
        var sw = h('span', 'swatch');
        sw.style.background = r.gang.color;
        name.appendChild(sw);
      }
      name.appendChild(document.createTextNode(f.fighter));
      li.appendChild(name);

      var bits = [];
      if (f.archetype) bits.push(f.archetype);
      if (r.gang) bits.push(r.gang.short || r.gang.name);
      bits.push('cycle ' + f.cycle);
      bits.push(r.games + (r.games === 1 ? ' game' : ' games'));
      if (r.xp) bits.push(r.xp + ' experience');
      if (r.kills) bits.push(r.kills + ' taken out');
      if (r.renown) bits.push(r.renown + ' renown');
      li.appendChild(h('p', 'grave-what', bits.join('  \u00b7  ')));

      if (f.what) li.appendChild(h('p', 'grave-how', f.what));

      /* A badge outlives the fighter. Nobody on this list has one yet,
         and the first who does should not need the page changing. */
      r.honours.forEach(function (o) {
        var line = h('p', 'grave-honour');
        line.appendChild(h('span', 'hero-honour-tag', o.title));
        if (o.what) line.appendChild(document.createTextNode(o.what));
        li.appendChild(line);
      });

      var where = h('p', 'grave-where');
      var b = f.battle ? battleOf(f.battle) : null;
      if (b) {
        where.appendChild(document.createTextNode('The game: '));
        where.appendChild(logLink(b));
      } else {
        where.appendChild(document.createTextNode(
          'Not killed in a game \u2014 died between them, in the cycle ' +
          f.cycle + ' downtime.'));
      }
      li.appendChild(where);

      list.appendChild(li);
    });
    host.appendChild(list);
  }

  /* ---------- rosters ----------

     A roster is its own file under data/rosters/, hand-kept, one per gang,
     and the gang record points at it. It is fetched the first time somebody
     opens the fold and cached after that, so a gang nobody expands costs
     nothing and an edit to a fighter never touches campaign.json.

     The fold is shut on load. Open, it is the whole sheet: statline,
     weapons, skills, rules and gear, in the order the paper roster has
     them. */
  var STAT_HEAD = ['M', 'WS', 'BS', 'S', 'T', 'W', 'I', 'A', 'Sv', 'Ld', 'Cl', 'Wil', 'Int'];
  var rosterCache = {};

  /* The keyword list is the fighter's rank and everything else about them
     at once, in the order the sheet prints it. The tally reads the rank
     back out: a fighter who is both Leader and Champion counts once, as
     the highest thing they are. */
  var RANK_ORDER = ['Leader', 'Champion', 'Ganger', 'Prospect', 'Juve',
                    'Brute', 'Beast', 'Hybrid', 'Hanger-on'];

  function rankOf(f) {
    var kw = f.keywords || [];
    for (var i = 0; i < RANK_ORDER.length; i++) {
      if (kw.indexOf(RANK_ORDER[i]) !== -1) return RANK_ORDER[i];
    }
    return null;
  }

  function rosterLine(f) {
    var kw = (f.keywords || []).join(', ');
    return [f.archetype, kw].filter(Boolean).join(' \u2022 ');
  }

  /* What an alliance adds to the gang rating. It is paid out of stash
     and it counts for as long as the alliance holds, so it is summed
     with the fighters rather than written onto one of them — a
     delegation member dying must not take the tithe off the rating, and
     breaking the alliance must take all of it off at once. */
  function allianceWorth(r) {
    return (r && r.alliance && r.alliance.value) || 0;
  }

  function rosterSummary(r) {
    var fs_ = r.fighters || [];
    var byRank = {};
    fs_.forEach(function (f) {
      var rank = rankOf(f);
      if (rank) byRank[rank] = (byRank[rank] || 0) + 1;
    });
    /* Nothing on an adversary sheet is a fighter: they were not hired,
       they do not advance and they do not come off a roster when they
       die. They are models on a sheet. */
    var noun = r.adversary ? ' model' : ' fighter';
    var parts = [fs_.length + noun + (fs_.length === 1 ? '' : 's')];
    RANK_ORDER
      .forEach(function (rank) {
        var n = byRank[rank];
        if (!n) return;
        var word = rank.toLowerCase();
        parts.push(n + ' ' + (n === 1 ? word : word + 's'));
      });
    var rating = fs_.reduce(function (n, f) { return n + (f.rating || 0); }, 0) +
                 allianceWorth(r);
    /* A sheet of things nobody bought has no rating, and a nought is a
       worse answer than saying nothing: it reads as a gang worth
       nothing rather than as a thing with no price. */
    if (rating) parts.push(rating + ' rating');
    return parts.join(' \u00b7 ');
  }

  /* ---------- the experience fold ----------

     Same treatment as the stash and the standing. Nothing in the data
     stores a fighter's experience total: the card's number is a sheet
     value plus everything the log has credited since, and until this
     fold existed the only way to see the working was to read the
     battle records one at a time.

     What it is actually for is arguments. A player's own tracker and
     this one disagree sooner or later, and the disagreement is always
     in one row — a base taken off the wrong edition's book, or a game
     nobody wrote a reason against. One row per source, the reason in
     the open rather than in a tooltip, and a total at the bottom that
     has to match the header.

     A game with no xpFor says so out loud. That blank is the single
     most useful thing in the table: it is where every gap found so far
     has turned out to live. */
  function xpFold(f, gang, games, acts, total) {
    var paid = acts.filter(function (e) { return e.xp; });
    var lv = levelOf(total);

    var box = h('details', 'fold is-ledger');
    var head = 'Experience \u2014 ' + total + ' XP';
    if (lv) {
      head += ', level ' + lv.level + ' ' + lv.title;
      if (lv.next) head += ', ' + (lv.next - total) + ' more to level ' + (lv.level + 1);
    }
    box.appendChild(h('summary', 'fold-summary', head));

    var body = h('div', 'fold-body');
    var tbl = h('table', 'ledger-table');
    var hr = h('tr');
    ['When', 'What for', 'XP'].forEach(function (k) { hr.appendChild(h('th', null, k)); });
    var thead = h('thead'); thead.appendChild(hr);
    var tb = h('tbody');

    function row(whenEl, whatEl, amount) {
      var tr = h('tr');
      tr.appendChild(whenEl);
      tr.appendChild(whatEl);
      tr.appendChild(h('td', 'led-amt', (amount > 0 ? '+' : '') + amount));
      tb.appendChild(tr);
    }

    function whenCell(cycle, fallback) {
      var td = h('td', 'led-when');
      if (cycle == null) {
        td.appendChild(h('span', 'led-cycle', fallback));
        return td;
      }
      var w = whenOf(cycle);
      td.appendChild(h('span', 'led-cycle', 'Cycle ' + w.cycle));
      if (w.phase) td.appendChild(h('span', 'led-phase', w.phase));
      return td;
    }

    /* The sheet's own number first, because it is where the fighter
       started and because it is the row that is wrong when a roster was
       built off an older edition of the book. */
    if (f.xp != null) {
      var w0 = h('td', 'led-when');
      w0.appendChild(h('span', 'led-cycle', 'On the sheet'));
      w0.appendChild(h('span', 'led-phase', 'before the log'));
      var t0 = h('td', 'led-what');
      t0.appendChild(document.createTextNode(
        'Starting experience' + (f.archetype ? ' \u2014 ' + f.archetype : '')));
      row(w0, t0, f.xp);
    }

    /* Then the games, oldest first: an experience total is a climb and
       reads as one, which is the other way round from a stash.

       Sorted on the log's own order and not on the date. Half the
       battles carry no date at all, and an empty string sorts before
       every real one, so comparing dates puts the undated games first
       inside their cycle — which is backwards. The order they were
       written down in is already the order they happened in. */
    var order = state.data.battles || [];
    games.slice().sort(function (x, y) {
      return ((x.battle.cycle || 0) - (y.battle.cycle || 0)) ||
             (order.indexOf(x.battle) - order.indexOf(y.battle));
    }).forEach(function (g) {
      var td = h('td', 'led-what');
      td.appendChild(logLink(g.battle));
      var why = g.xpFor || null;
      var part = h('span', 'led-part' + (why ? '' : ' is-off'),
        why || 'no reason recorded');
      if (!why) part.title = 'The log credits the experience but records no ' +
        'reason for it. A row like this is where a disagreement with a ' +
        'player\u2019s own tracker usually turns out to be.';
      td.appendChild(part);
      row(whenCell(g.battle.cycle, '\u2013'), td, g.xp);
    });

    /* And what was earned away from a floor. */
    paid.forEach(function (e) {
      var td = h('td', 'led-what');
      td.appendChild(document.createTextNode(e.action));
      if (e.notes) td.title = e.notes;
      row(whenCell(e.cycle, '\u2013'), td, e.xp);
    });

    var foot = h('tr', 'led-total');
    foot.appendChild(h('td', 'led-when', ''));
    foot.appendChild(h('td', 'led-what', 'Experience'));
    foot.appendChild(h('td', 'led-amt', String(total)));
    var tfoot = h('tfoot'); tfoot.appendChild(foot);
    tbl.appendChild(thead); tbl.appendChild(tb); tbl.appendChild(tfoot);
    body.appendChild(tbl);

    var note = 'Nothing in the data stores an experience total: this table is ' +
      'where the number at the top of the card comes from. The first row is ' +
      'what the roster was written down with and everything under it is what ' +
      'the campaign has credited since.';
    if (lv && lv.next) {
      note += ' Level ' + (lv.level + 1) + ' is at ' + lv.next + '.';
    }
    body.appendChild(h('p', 'fold-note', note));

    box.appendChild(body);
    return box;
  }

  function fighterCard(f, gang) {
    var card = h('article', 'fighter');

    /* The sheet's experience is where the fighter started: what they had
       the day the roster was written down. Everything the log has credited
       them with since is added on, so the number in the corner is what
       they are worth now rather than what they were worth then. */
    var games = gang ? logXpOf(gang.id, f.name) : [];
    var earned = games.reduce(function (n, g) { return n + g.xp; }, 0);
    var acts = gang ? endOfCycleOf(gang.id, f.name) : [];
    var trained = acts.reduce(function (n, e) { return n + (e.xp || 0); }, 0);
    var total = (f.xp || 0) + earned + trained;

    var head = h('div', 'fighter-head');
    head.appendChild(h('h4', 'fighter-name', f.name));

    /* Whatever is stopping this fighter, said once and said first. An
       active fighter gets nothing, because that is what active means. */
    var cond = gang ? fighterCondition(gang.id, f.name) : null;
    if (cond) {
      var cEl = h('span', 'fighter-condition is-' + cond.key, cond.label);
      cEl.title = cond.why + (cond.key === 'critical'
        ? ' A doctor before the cycle turns, or the gang lose them.'
        : cond.key === 'recovery'
          ? ' Out until the cycle turns, or until a doctor sees them.'
          : '');
      head.appendChild(cEl);
    }
    if (f.rating != null) head.appendChild(h('span', 'fighter-rating', f.rating + ' rating'));
    if (f.xp != null || earned || trained) {
      var xpEl = h('span', 'fighter-xp' + (earned || trained ? ' is-earned' : ''),
                   total + ' XP');
      if (earned || trained) {
        var split = [f.xp != null ? f.xp + ' on the sheet' : 'nothing on the sheet'];
        if (earned) split.push(earned + ' out of the log');
        if (trained) split.push(trained + ' between games');
        xpEl.title = split.join(', ') + '.';
      }
      head.appendChild(xpEl);
    }
    var lv = levelOf(f.xp != null || earned || trained ? total : null);
    if (lv) {
      var lvEl = h('span', 'fighter-level', 'L' + lv.level + ' \u00b7 ' + lv.title);
      lvEl.title = lv.next
        ? (lv.next - total) + ' more to level ' + (lv.level + 1)
        : 'The top of the ladder';
      head.appendChild(lvEl);
    }
    /* Renown is the Heroes board's number, and it belongs here too: the
       card is where somebody looks when they want to know what one
       fighter has actually done. A fighter who has done nothing yet has
       no chip rather than a nought. */
    if (gang) {
      var rp = renownParts(gang.id, f.name);
      var ren = renownFrom(rp);
      if (ren > 0) {
        var renEl = h('span', 'fighter-renown', ren + ' renown');
        renEl.title = renownWorking(rp).join(' + ') +
                      (rp.parked
                        ? '. The ' + (rp.parked === 1 ? 'point' : rp.parked + ' points') +
                          ' for standing on an objective ' +
                          (rp.parked === 1 ? 'does' : 'do') + ' not pay renown.'
                        : '.');
        head.appendChild(renEl);
      }
    }
    card.appendChild(head);
    card.appendChild(h('p', 'fighter-role', rosterLine(f)));
    if (f.status) card.appendChild(h('p', 'fighter-status', f.status));

    /* statline */
    if ((f.stats || []).length) {
      var wrap = h('div', 'stat-scroll');
      var tbl = h('table', 'statline');
      var hr = h('tr');
      STAT_HEAD.forEach(function (k, n) {
        var th = h('th', n === 9 ? 'is-split' : null, k);
        hr.appendChild(th);
      });
      var br = h('tr');
      var mods = gang ? injuryMods(gang.id, f.name) : {};
      f.stats.forEach(function (v, n) {
        var base = n === 9 ? 'is-split' : null;
        var list = mods[n];
        var by = (list || []).reduce(function (t, x) { return t + x.by; }, 0);
        var shown = by ? shiftStat(v, by, isTargetStat(v)) : null;
        if (shown == null || shown === String(v)) {
          br.appendChild(h('td', base, String(v)));
          return;
        }
        /* The sign on the record is how much good it did them, so a
           minus is a worse fighter whichever way the number moved. */
        var td = h('td', (base ? base + ' ' : '') + 'stat-mod ' +
                         (by < 0 ? 'is-worse' : 'is-better'), shown);
        td.title = list.map(function (x) { return x.why; }).join('; ') +
                   '. The sheet says ' + v + '.';
        br.appendChild(td);
      });
      var thead = h('thead'); thead.appendChild(hr);
      var tbody = h('tbody'); tbody.appendChild(br);
      tbl.appendChild(thead); tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      card.appendChild(wrap);
      var moved = Object.keys(mods).length;
      if (moved) {
        var why = [];
        Object.keys(mods).forEach(function (k) {
          mods[k].forEach(function (x) {
            if (why.indexOf(x.why) < 0) why.push(x.why);
          });
        });
        card.appendChild(h('p', 'stat-foot',
          'Carrying ' + why.join(' and ') + '. The line above is what they ' +
          'fight at now; hover a marked number for what the sheet says.'));
      }
    }

    /* weapons */
    if ((f.weapons || []).length) {
      var ww = h('div', 'stat-scroll');
      var wt = h('table', 'weapons');
      var wh = h('tr');
      ['Weapon', 'SR', 'LR', 'Str', 'AP', 'L', 'Traits'].forEach(function (k) {
        wh.appendChild(h('th', null, k));
      });
      var wb = h('tbody');
      f.weapons.forEach(function (w) {
        var tr = h('tr');
        tr.appendChild(h('td', 'wep-name', w.name));
        ['sr', 'lr', 'str', 'ap', 'l'].forEach(function (k) {
          tr.appendChild(h('td', 'wep-num', w[k] == null || w[k] === '' ? '\u2013' : String(w[k])));
        });
        tr.appendChild(h('td', 'wep-traits', (w.traits || []).join(', ') || '\u2013'));
        wb.appendChild(tr);
      });
      var wthead = h('thead'); wthead.appendChild(wh);
      wt.appendChild(wthead); wt.appendChild(wb);
      ww.appendChild(wt);
      card.appendChild(ww);
    }

    [['Skills', f.skills], ['Rules', f.rules], ['Wargear', f.wargear]].forEach(function (pair) {
      if (!(pair[1] || []).length) return;
      var p = h('p', 'fighter-extra');
      p.appendChild(h('span', 'fighter-extra-label', pair[0]));
      p.appendChild(document.createTextNode(' ' + pair[1].join(', ')));
      card.appendChild(p);
    });

    /* Where the number at the top of the card comes from, one row per
       source and a total that has to match it. Rendered for anybody with
       a sheet value or a single point off a floor, because "why is this
       fighter on 37" is a fair question even when they have never
       fought. */
    if (f.xp != null || games.length || trained) {
      card.appendChild(xpFold(f, gang, games, acts, total));
    }

    if (acts.length) {
      var abox = h('div', 'fighter-log');
      var alead = h('p', 'fighter-extra');
      alead.appendChild(h('span', 'fighter-extra-label', 'Between games'));
      alead.appendChild(document.createTextNode(' ' + acts.length +
        (acts.length === 1 ? ' end-of-cycle action' : ' end-of-cycle actions') +
        (trained ? ', worth ' + trained + ' XP' : ', none of it worth experience')));
      abox.appendChild(alead);

      var alist = h('ul', 'flog-list');
      acts.forEach(function (e) {
        var li = h('li', 'flog is-downtime');
        if (e.notes) li.title = e.notes;
        li.appendChild(h('span', 'flog-act',
          'Cycle ' + e.cycle + ' \u2014 ' + e.action));
        li.appendChild(h('span', 'flog-xp', (e.xp || 0) + ' XP'));
        alist.appendChild(li);
      });
      abox.appendChild(alist);
      card.appendChild(abox);
    }

    return card;
  }

  function fillRoster(host, r, gang) {
    host.textContent = '';
    var fs_ = r.fighters || [];
    if (!fs_.length) {
      host.appendChild(h('p', 'fold-note', 'The file is there but it has nobody in it yet.'));
      return;
    }
    var rating = fs_.reduce(function (n, f) { return n + (f.rating || 0); }, 0) +
                 allianceWorth(r);
    if (r.alliance) {
      host.appendChild(h('p', 'fold-note',
        'Allied with the ' + r.alliance.name + ', which cost ' +
        r.alliance.value + ' credits out of stash and counts toward the ' +
        'rating for as long as the alliance holds.'));
    }
    if (gang && gang.rating != null && gang.rating !== rating) {
      host.appendChild(h('p', 'fold-note is-off',
        'The sheet adds up to ' + rating + ' and the gang record says ' + gang.rating +
        '. One of the two is out of date.'));
    }
    if (r.updated) {
      host.appendChild(h('p', 'fold-note', 'Sheet as of ' + r.updated + '.'));
    }
    fs_.forEach(function (f) { host.appendChild(fighterCard(f, gang)); });

    /* The dead are off the sheet, so they are listed after it rather than
       among it. A gang that has lost nobody gets no line. */
    var gone = (state.data.fallen || []).filter(function (f) {
      return gang && f.gang === gang.id;
    });
    if (gone.length) {
      var box = h('div', 'fallen');
      box.appendChild(h('h5', 'fallen-head',
        gone.length === 1 ? 'One name off the sheet' : gone.length + ' names off the sheet'));
      gone.forEach(function (f) {
        var p = h('p', 'fallen-line');
        p.appendChild(h('b', null, f.fighter));
        p.appendChild(document.createTextNode(
          ' — cycle ' + f.cycle + '. ' + (f.what || '')));
        box.appendChild(p);
      });
      host.appendChild(box);
    }
  }

  /* The fold does the fetching, once, the first time it is opened. */
  function rosterFold(g, owner, label) {
    if (owner === undefined) owner = g;
    var box = h('details', 'fold is-roster');
    var sum = h('summary', 'fold-summary', label || 'Roster');
    box.appendChild(sum);
    var host = h('div', 'fold-body');
    host.appendChild(h('p', 'fold-note', 'Reading the sheet\u2026'));
    box.appendChild(host);

    var loaded = false;
    box.addEventListener('toggle', function () {
      if (!box.open || loaded) return;
      loaded = true;
      if (rosterCache[g.id]) { fillRoster(host, rosterCache[g.id], owner); return; }
      fetch(g.roster, { cache: 'no-cache' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function (r) {
          rosterCache[g.id] = r;
          sum.textContent = (label || 'Roster') + ' \u2014 ' + rosterSummary(r);
          fillRoster(host, r, owner);
        })
        .catch(function (e) {
          loaded = false;
          host.textContent = '';
          host.appendChild(h('p', 'fold-note is-off',
            'Could not read ' + g.roster + ' (' + e.message + '). Close and open to try again.'));
        });
    });

    return box;
  }

  /* One card. Every gang here is a player; some play by their own rules,
     which the card states. Holdings in the deep are counted rather than
     named, because the deep stays unsurveyed until a gang walks it. */
  function gangCard(g) {
    var held = holdingsOf(g);
    var deep = deepHoldingsOf(g);

    var card = h('article', 'gang-card' + (g.rules ? ' is-unseen' : ''));
    card.style.borderLeftColor = g.color;

    var side = h('div', 'gang-side');
    var top = h('div', 'gang-card-head');
    /* A gang with a badge shows it instead of the colour chip. The badge
       carries the colour anyway, and a gang without one is not made to
       look like it is missing something. */
    if (g.logo) {
      var badge = document.createElement('img');
      badge.className = 'gang-logo';
      badge.src = g.logo;
      badge.alt = '';
      badge.width = 96;
      badge.height = 96;
      badge.loading = 'lazy';
      top.appendChild(badge);
    } else {
      var sw = h('span', 'swatch');
      sw.style.background = g.color;
      top.appendChild(sw);
    }
    var titles = h('div', 'gang-card-titles');
    titles.appendChild(h('h3', 'gang-card-name', g.name));
    titles.appendChild(h('p', 'gang-card-house',
      g.house + (g.player ? ' \u00b7 ' + g.player : '')));
    top.appendChild(titles);
    side.appendChild(top);

    if (g.motto) {
      side.appendChild(h('p', 'gang-card-motto', '“' + g.motto + '”'));
    }
    if (g.rules) side.appendChild(h('p', 'gang-card-rules', g.rules));

    /* An alliance is the one thing on a tile that can be gone next cycle
       without anybody losing a fighter or a holding, so it says what it
       cost as well as who it is with: that is the number that leaves the
       rating the day the alliance breaks. */
    if (g.alliance) {
      var ally = h('p', 'gang-card-alliance');
      ally.appendChild(h('span', 'alliance-tag', 'Allied'));
      ally.appendChild(h('span', 'alliance-name', g.alliance.name));
      if (g.alliance.value) {
        ally.appendChild(h('span', 'alliance-worth',
          g.alliance.value + ' of the rating'));
      }
      ally.title = 'Allied with the ' + g.alliance.name + '. The ' +
        g.alliance.value + ' credits it cost count toward the gang rating ' +
        'for as long as the alliance holds, and come off it the day it breaks.';
      side.appendChild(ally);
    }

    var stats = h('div', 'gang-stats');
    [
      ['Rating', g.rating != null ? g.rating : '\u2014'],
      ['Stash', stashOf(g)],
      ['Rep', repOf(g)],
      ['Income', incomeOf(g) + '/cycle'],
      ['Taken out', takedownsOf(g)]
    ].forEach(function (pair) {
      var cell = h('div', 'gang-stat');
      cell.appendChild(h('span', 'gang-stat-label', pair[0]));
      cell.appendChild(h('strong', null, String(pair[1])));
      stats.appendChild(cell);
    });
    side.appendChild(stats);
    card.appendChild(side);

    var list = h('ul', 'holdings');
    held.forEach(function (t) {
      var li = h('li', 'holding');
      var row = h('div', 'holding-row');
      var link = h('button', 'holding-name');
      link.type = 'button';
      link.textContent = t.name;
      link.title = 'Show ' + t.name + ' on the map';
      link.addEventListener('click', function () { select(t.id, true); });
      row.appendChild(link);
      if (t.settlement) row.appendChild(h('span', 'tag settlement', 'Stronghold'));
      row.appendChild(h('span', 'holding-income', (incomeOn(t) || 0) + ' cr'));
      if (adjustOf(t)) {
        var mark = h('span', 'holding-adjust', adjustOf(t) > 0 ? '+5' : '\u22125');
        mark.title = t.income + ' on the card, ' + adjustWhy(t);
        row.appendChild(mark);
      }
      li.appendChild(row);
      li.appendChild(h('p', 'holding-type', t.type || 'Unknown type'));
      if (t.boon) li.appendChild(h('p', 'holding-boon', t.boon));
      if (t.standing) {
        li.appendChild(h('p', 'holding-boon is-standing', t.standing + ', the whole time it is held'));
      }
      list.appendChild(li);
    });

    deep.filter(function (t) { return t.surveyed; }).forEach(function (t) {
      var li = h('li', 'holding is-walked');
      var row = h('div', 'holding-row');
      var link = h('button', 'holding-name');
      link.type = 'button';
      link.textContent = displayName(t);
      link.title = 'Show ' + displayName(t) + ' on the map';
      link.addEventListener('click', function () { select(t.id, true); });
      row.appendChild(link);
      row.appendChild(h('span', 'tag deep-tag', 'In the deep'));
      row.appendChild(h('span', 'holding-income', (incomeOn(t) || 0) + ' cr'));
      /* Same marker the surface holdings get: a deep cell is adjusted on
         the same terms, so the five has to be explained here too. */
      if (adjustOf(t)) {
        var dmark = h('span', 'holding-adjust', adjustOf(t) > 0 ? '+5' : '−5');
        dmark.title = t.income + ' on the card, ' + adjustWhy(t);
        row.appendChild(dmark);
      }
      li.appendChild(row);
      li.appendChild(h('p', 'holding-type', t.type || 'Unknown type'));
      if (t.boon) li.appendChild(h('p', 'holding-boon', t.boon));
      list.appendChild(li);
    });

    var blank = deep.filter(function (t) { return !t.surveyed; });
    if (blank.length) {
      var li = h('li', 'holding is-deep');
      li.appendChild(h('div', 'holding-row',
        blank.length === 1 ? 'One more holding in the deep'
                           : blank.length + ' more holdings in the deep'));
      li.appendChild(h('p', 'holding-type',
        'Nobody has walked them, so nobody has charted which they are.'));
      list.appendChild(li);
    }

    if (!held.length && !deep.length) {
      list.appendChild(h('li', 'holding is-empty', 'Holds nothing on the charted map.'));
    }

    /* So the holdings and this one line add up to the figure in the
       corner, instead of the reader wondering where the rest came from.

       It sits beside the ground rather than among it. The holdings wrap
       three to a row and this one does not wrap at all: it is a single
       standing line, it is not a territory, and a gang that takes one
       more holding should not shunt it down the card. */
    var wrap = h('div', 'holdings-wrap');
    wrap.appendChild(list);

    var repPay = repIncomeOf(g);
    if (repPay) {
      var repLi = h('div', 'holding is-standing standing-tile');
      var repRow = h('div', 'holding-row');
      repRow.appendChild(h('span', 'holding-name is-plain', 'Standing in the Reach'));
      repRow.appendChild(h('span', 'holding-income', repPay + ' cr'));
      repLi.appendChild(repRow);
      repLi.appendChild(h('p', 'holding-type',
        repOf(g) + ' reputation at ' + REP_RATE + ' credits a cycle. Not ground: it ' +
        'pays while the Reach thinks well of them and stops when it does not.'));
      wrap.appendChild(repLi);
    }

    /* And what comes straight back off it again. Same shape as the
       standing line, the other way round, so the two of them and the
       holdings add up to the figure in the corner. */
    obligationsOf(g).forEach(function (o) {
      var li = h('div', 'holding is-standing is-owed standing-tile');
      var row = h('div', 'holding-row');
      row.appendChild(h('span', 'holding-name is-plain', o.what));
      row.appendChild(h('span', 'holding-income', '−' + o.amount + ' cr'));
      li.appendChild(row);
      li.appendChild(h('p', 'holding-type',
        o.note || ('Due every cycle from ' + o.from + ' to ' + o.to + '.')));
      wrap.appendChild(li);
    });

    card.appendChild(wrap);

    /* Standing agreements, from either side of them. */
    var deals = accordsNow().filter(function (a) {
      return accordSides(a).indexOf(g.id) >= 0;
    });
    if (deals.length) {
      var box = h('div', 'accords');
      box.appendChild(h('h5', 'accords-head',
        deals.length === 1 ? 'An understanding' : 'Understandings'));
      deals.forEach(function (a) {
        var other = gangOf(accordOther(a, g.id));
        var p = h('p', 'accord-line');
        p.appendChild(h('b', null, (a.kind || 'Agreement') + ' with ' +
          (other ? (other.short || other.name) : '—')));
        p.appendChild(document.createTextNode(' — ' + a.what + ', ' + accordUntil(a) + '.'));
        box.appendChild(p);
      });
      card.appendChild(box);
    }

    card.appendChild(repFold(g));
    card.appendChild(stashFold(g));
    var lock = lockupFold(g);
    if (lock) card.appendChild(lock);
    if (g.roster) card.appendChild(rosterFold(g));
    return card;
  }

  function drawGangs() {
    var host = document.getElementById('panel-gangs');
    host.textContent = '';
    var all = state.data.gangs || [];
    if (!all.length) {
      host.appendChild(h('p', 'detail-empty', 'No gangs in the data yet.'));
      return;
    }
    /* an arbitrator's hidden gang stays off the page here too */
    var players = visibleGangs();

    var head = h('div', 'plan-head');
    head.appendChild(h('h2', null, 'The gangs of the Hollow Reach'));
    var holdings = players.reduce(function (n, g) { return n + holdingsOf(g).length; }, 0);
    var purse = players.reduce(function (n, g) { return n + incomeOf(g); }, 0);
    head.appendChild(h('p', 'plan-where',
      players.length + ' gangs hold ' + holdings + ' charted territories between them, ' +
      'worth ' + purse + ' credits a cycle.'));
    host.appendChild(head);

    var grid = h('div', 'gang-grid');
    players.slice().sort(function (a, b) {
      return byRating(a, b) || incomeOf(b) - incomeOf(a);
    }).forEach(function (g) { grid.appendChild(gangCard(g)); });
    host.appendChild(grid);

    host.appendChild(h('p', 'hint plan-hint',
      'Rating is whatever the arbitrator last wrote into data/campaign.json. ' +
      'Stash, reputation and income are all worked out: the stash from every ' +
      'payout on record, reputation from one to start plus the battles and the ' +
      'standings of the ground held, income from the holdings listed here.'));
  }


  /* ---------- heroes ----------

     Three things earn a fighter a place, so the board adds all three up
     and calls the sum renown:

       every experience point the log has paid them     1 each
       every model they have put out of action          3 each
       a model who stood in the top three of this board  3 more
       every lasting injury they carry out of a game    2 each
       every honour the arbitrator has written down     5 each

     The weights are a judgement, not a rule out of the book, so the row
     shows its own working: the three figures are printed beside the
     total and anyone can check it. A takedown is worth more than the
     experience it pays because a gang that fights wins ground, and an
     honour is worth more again because somebody had to decide it was
     worth remembering. A scar is worth the least of the four and is
     worth anything at all because the Reach remembers a fighter who
     came back wrong from somewhere. It counts the lasting injury, not
     the knockdown: going out of action and getting up again is a bad
     afternoon, and the board does not pay for bad afternoons.

     Experience is counted from the log only, never off the sheet. A
     Leader is written down with sixty-odd before a shot is fired and a
     Prospect with one, and neither of them fought for that; ranking on
     the total would rank the roster rather than the campaign.

     The point for standing on an objective comes back out again too.
     The book pays it once per model per battle for being in the right
     square when a turn ends, and it buys a level like any other point,
     but nobody did anything to the other gang to get it. It stays in a
     fighter's experience and out of their renown.

     The board needs every roster at once, which the Gangs tab only ever
     loads one at a time, so the first look fetches the missing ones and
     the cache is shared with the folds. */
  var RENOWN = { xp: 1, takedown: 3, scar: 2, honour: 5 };
  /* How far down the board reads. Ten was the whole field when the
     campaign started and is now about a sixth of it, which was putting
     badged fighters off the end: an honour the arbitrator wrote down
     should be somewhere a reader can find it. Fifteen is still a board
     rather than a list. */
  var HERO_LIMIT = 15;

  function withRosters(then) {
    var want = (state.data.gangs || []).filter(function (g) {
      return g.roster && !rosterCache[g.id];
    });
    if (!want.length) { then(); return; }
    var left = want.length;
    want.forEach(function (g) {
      fetch(g.roster, { cache: 'no-cache' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; })
        .then(function (r) {
          if (r) rosterCache[g.id] = r;
          if (!--left) then();
        });
    });
  }

  /* Everything the campaign knows about one fighter, gathered across every
     game they are written into and every honour against their name. The
     sheet is looked up for what they are and what they started on; a
     fighter the log names who is on no sheet still counts, because the
     game happened either way. */
  function heroRows() {
    var by = {};
    var order = [];

    function rowFor(gangId, name) {
      var key = gangId + '|' + name;
      if (!by[key]) {
        by[key] = { gang: gangOf(gangId), name: name, earned: 0, parked: 0,
                    kills: 0, games: 0, down: 0, hurt: [], honours: [],
                    feared: [], best: null };
        order.push(key);
      }
      return by[key];
    }

    (state.data.battles || []).forEach(function (b) {
      (b.rewards || []).forEach(function (r) {
        (r.fighters || []).forEach(function (f) {
          var row = rowFor(r.gang, f.fighter);
          row.earned += f.xp || 0;
          /* Stood on a crate: the point counts, the renown does not. */
          if (f.objective) row.parked += 1;
          row.kills += f.takedowns || 0;
          row.feared = row.feared.concat(fearedIn(r.gang, b, f.tookOut));
          row.games += 1;
          if (f.outOfAction) row.down += 1;
          if (f.injury) row.hurt.push(f.injury);
          /* The single best night they have had, kept for the line under
             their name. A tie goes to the earlier game. */
          if (f.xpFor && (!row.best || (f.xp || 0) > row.best.xp)) {
            row.best = { xp: f.xp || 0, why: f.xpFor, battle: b };
          }
        });
      });
    });

    (state.data.honours || []).forEach(function (o) {
      rowFor(o.gang, o.fighter).honours.push(o);
    });

    order.forEach(function (k) {
      var row = by[k];
      var r = row.gang ? rosterCache[row.gang.id] : null;
      var sheet = null;
      ((r && r.fighters) || []).forEach(function (f) {
        if (f.name === row.name) sheet = f;
      });
      row.archetype = sheet ? sheet.archetype : null;
      row.start = sheet ? sheet.xp : null;
      /* Training raises what a fighter is worth, and therefore their
         level, but never their renown: everybody gets the same actions
         and a fighter in recovery gets none, so ranking on them would
         rank the downtime rather than the campaign. */
      row.trained = row.gang ? downtimeXpOf(row.gang.id, row.name) : 0;
      row.total = (sheet && sheet.xp != null ? sheet.xp : 0) +
                  row.earned + row.trained;
      row.fought = row.earned - row.parked;
      row.renown = renownFrom(row);
    });

    /* Most renown first. A tie goes to the one who took more models out,
       then to whoever did it in fewer games, then alphabetically, so the
       order never wobbles between loads. */
    return order.map(function (k) { return by[k]; })
      .filter(function (row) { return row.renown > 0; })
      .sort(function (a, b) {
        return (b.renown - a.renown) || (b.kills - a.kills) ||
               (a.games - b.games) || a.name.localeCompare(b.name);
      });
  }

  function drawHeroes() {
    var host = document.getElementById('panel-heroes');
    if (host.getAttribute('data-drawn') === 'yes') return;
    host.setAttribute('data-drawn', 'yes');
    host.textContent = '';
    host.appendChild(h('p', 'detail-empty', 'Reading every sheet\u2026'));
    withRosters(function () { fillHeroes(host); });
  }

  function fillHeroes(host) {
    var rows = heroRows();
    host.textContent = '';
    host.appendChild(h('h2', 'panel-title', 'Heroes of the Hollow Reach'));

    if (!rows.length) {
      host.appendChild(h('p', 'detail-empty',
        'Nobody has done anything yet. The board fills up as the log does.'));
      return;
    }

    var top = rows.slice(0, HERO_LIMIT);
    host.appendChild(h('p', 'panel-sub',
      'The ' + top.length + ' most renowned fighters in the Reach' +
      (rows.length > top.length
        ? ', out of ' + rows.length + ' who have earned a place at all' : '') + '.'));

    var list = h('ol', 'hero-list');
    top.forEach(function (row, i) {
      var li = h('li', 'hero' + (i < 3 ? ' is-podium rank-' + (i + 1) : ''));
      li.appendChild(h('span', 'hero-rank', String(i + 1)));

      var who = h('div', 'hero-who');
      var name = h('p', 'hero-name');
      if (row.gang) {
        var sw = h('span', 'swatch');
        sw.style.background = row.gang.color;
        name.appendChild(sw);
      }
      name.appendChild(document.createTextNode(row.name));
      who.appendChild(name);

      var bits = [];
      var lv = row.start != null ? levelOf(row.total) : null;
      if (lv) bits.push('L' + lv.level + ' ' + lv.title);
      if (row.archetype) bits.push(row.archetype);
      if (row.gang) bits.push(row.gang.short || row.gang.name);
      bits.push(row.games + (row.games === 1 ? ' game' : ' games'));
      if (row.kills) {
        /* Per game once there is more than one game to average over. On a
           single outing the rate is the count, and saying "a game" about
           it reads like a claim nobody has tested. */
        bits.push(row.games > 1
          ? (row.kills / row.games).toFixed(1).replace(/\.0$/, '') + ' taken out a game'
          : row.kills + ' taken out');
      }
      if (row.down) {
        bits.push(row.down + (row.down === 1 ? ' time down' : ' times down'));
      }
      who.appendChild(h('p', 'hero-what', bits.join(' \u00b7 ')));

      row.honours.forEach(function (o) {
        var line = h('p', 'hero-honour');
        line.appendChild(h('span', 'hero-honour-tag', o.title || 'Honour'));
        line.appendChild(document.createTextNode(o.what));
        who.appendChild(line);
      });

      if (row.best && row.best.why) {
        var why = h('p', 'hero-why');
        why.appendChild(logLink(row.best.battle));
        why.appendChild(h('span', 'hero-why-text', row.best.why));
        who.appendChild(why);
      }

      if (row.hurt.length) {
        who.appendChild(h('p', 'hero-hurt', row.hurt.join(' \u00b7 ')));
      }
      li.appendChild(who);

      var score = h('div', 'hero-score');
      score.appendChild(h('strong', 'hero-renown', String(row.renown)));
      score.appendChild(h('span', 'hero-score-label', 'renown'));

      /* The working: each part is what it contributed and what for, so the
         total adds up on the page without anybody reading the code. */
      score.appendChild(h('span', 'hero-sum', renownWorking(row).join(' + ')));
      if (row.start != null) {
        score.appendChild(h('span', 'hero-total', row.total + ' XP all told'));
      }
      li.appendChild(score);

      list.appendChild(li);
    });
    host.appendChild(list);

    host.appendChild(h('p', 'tally-foot',
      'Renown is one point per experience the log has paid them, ' +
      RENOWN.takedown + ' per model they have put out of action, ' +
      'twice that for one who stood in this board' + '\u2019' + 's top three on the ' +
      'night it happened, ' +
      RENOWN.scar + ' per lasting injury they carry out of a game, and ' +
      RENOWN.honour + ' per honour the arbitrator has written down. ' +
      'Experience is counted from the log only \u2014 a Leader starts with ' +
      'sixty of it and a Prospect with one, and neither of them fought ' +
      'for that, and nor did anybody fight for the point they get for ' +
      'standing on an objective, which comes back out as well. Ties go ' +
      'to the one who took more models out, then to whoever did it in ' +
      'fewer games.'));
  }

  /* ---------- tabs ---------- */

  function showTab(name) {
    var panels = { map: 'panel-map', campaign: 'panel-campaign', gangs: 'panel-gangs',
                   heroes: 'panel-heroes', memorial: 'panel-memorial',
                   triumphs: 'panel-triumphs', archeotech: 'panel-archeotech' };
    var tabs = { map: 'tab-map', campaign: 'tab-campaign', gangs: 'tab-gangs',
                 heroes: 'tab-heroes', memorial: 'tab-memorial',
                 triumphs: 'tab-triumphs', archeotech: 'tab-archeotech' };
    Object.keys(panels).forEach(function (key) {
      var on = key === name;
      document.getElementById(panels[key]).hidden = !on;
      var btn = document.getElementById(tabs[key]);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  /* ---------- chrome ---------- */

  function drawHeader() {
    var c = state.data.campaign || {};
    if (c.name) {
      document.getElementById('campaign-name').textContent = c.name;
      document.title = c.name;
    }
    document.getElementById('campaign-sector').textContent = c.sector || '';
    document.getElementById('meta-cycle').textContent = c.cycle != null ? c.cycle : '—';
    var nowPhase = phaseOfCycle(c.cycle);
    document.getElementById('meta-phase').textContent = nowPhase ? nowPhase.name.replace(/ Phase$/, '') : (c.phase || '—');
    document.getElementById('meta-edition').textContent = c.edition || '—';
    document.getElementById('meta-updated').textContent = c.lastUpdated || '—';
    document.getElementById('foot-arbitrator').textContent =
      c.arbitrator ? 'Arbitrator: ' + c.arbitrator : '';

    var notice = document.getElementById('notice');
    if (c.notice) { notice.textContent = c.notice; notice.hidden = false; }
  }

  /* ---------- boot ---------- */

  function boot(data) {
    state.data = data;
    state.byId = {};
    state.gangsById = {};
    state.gatewaysById = {};
    (data.territories || []).forEach(function (t) { state.byId[t.id] = t; });
    (data.gangs || []).forEach(function (g) { state.gangsById[g.id] = g; });
    (data.gateways || []).forEach(function (gw) { state.gatewaysById[gw.id] = gw; });
    state.adjust = computeAdjust();
    state.tunnelsById = {};
    (data.tunnels || []).forEach(function (t) { state.tunnelsById[t.id] = t; });

    drawHeader();
    drawMap();
    drawStandings();
    drawTimeline();
    drawGangs();
    drawMemorial();
    drawTriumphs();
    drawRelics();

    document.getElementById('tab-map').addEventListener('click', function () {
      showTab('map');
      if (['#campaign', '#gangs', '#heroes', '#memorial', '#triumphs',
           '#archeotech'].indexOf(window.location.hash) >= 0) {
        history.replaceState(null, '', state.selected ? '#' + state.selected : window.location.pathname);
      }
    });
    document.getElementById('tab-campaign').addEventListener('click', function () { select('campaign', true); });
    document.getElementById('tab-gangs').addEventListener('click', function () { select('gangs', true); });
    document.getElementById('tab-heroes').addEventListener('click', function () { select('heroes', true); });
    document.getElementById('tab-memorial').addEventListener('click', function () { select('memorial', true); });
    document.getElementById('tab-triumphs').addEventListener('click', function () { select('triumphs', true); });
    document.getElementById('tab-archeotech').addEventListener('click', function () { select('archeotech', true); });

    var fromHash = window.location.hash.replace(/^#/, '');
    if (fromHash) select(fromHash, false);

    window.addEventListener('hashchange', function () {
      select(window.location.hash.replace(/^#/, ''), false);
    });
  }

  fetch('data/campaign.json', { cache: 'no-cache' })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(boot)
    .catch(function (err) {
      var box = h('div', 'error', 'Could not load data/campaign.json — ' + err.message);
      document.body.insertBefore(box, document.querySelector('.layout'));
    });
})();
