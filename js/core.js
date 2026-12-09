/* Shared route engine: safe-import, route model, rendering, storage.
   Loaded by both the editor and the visitor route page. */
(function () {
  'use strict';

  const MAX_IMPORT_BYTES = 256 * 1024;
  const MAX_STORE_BYTES = 4 * 1024 * 1024;
  const KEYS = {
    current: 'wroute:published',
    previous: 'wroute:previous',
    handouts: 'wroute:handouts',
    meta: 'wroute:meta'
  };
  const L = window.localStorage;

  const uidCounter = { n: 0 };
  function makeUid() {
    uidCounter.n += 1;
    const rnd = Math.floor(Math.random() * 1e6).toString(36);
    return 'st-' + uidCounter.n + '-' + rnd;
  }

  function cleanId(value) {
    return String(value || '').replace(/[^\w.-]+/g, '-').slice(0, 80) || 'x';
  }

  function collapse(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  // ---------------------------------------------------------------- importer
  const TRANSPARENT = new Set(['SECTION', 'ARTICLE', 'DIV', 'SPAN', 'MAIN', 'BODY']);
  const CDROP = new Set([
    'SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED',
    'SVG', 'MATH', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON',
    'META', 'LINK', 'BASE', 'HEAD', 'VIDEO', 'AUDIO', 'CANVAS', 'SOURCE'
  ]);

  function carriesMarker(el) {
    return el.nodeType === 1 && (el.hasAttribute('id') || el.hasAttribute('data-marker'));
  }

  function hasMarkerDescendant(el) {
    if (el.nodeType !== 1) return false;
    return !!el.querySelector('[id],[data-marker]');
  }

  function isIgnorableText(node) {
    return node.nodeType === 3 && !collapse(node.nodeValue);
  }

  /* Flatten to blocks: station boundaries (anything carrying an id/marker) and
   prose runs. Wrappers that only group markered content are descended into so
   nested headings stay discoverable. */
  function collectBlocks(parent, blocks) {
    let prose = [];
    const flush = () => {
      if (prose.some((n) => !isIgnorableText(n))) blocks.push({ kind: 'prose', nodes: prose });
      prose = [];
    };
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 1) {
        const tag = node.tagName;
        if (CDROP.has(tag)) continue;
        if (carriesMarker(node)) {
          flush();
          blocks.push({ kind: 'station', node });
        } else if (TRANSPARENT.has(tag) && hasMarkerDescendant(node)) {
          flush();
          collectBlocks(node, blocks);
        } else {
          prose.push(node);
        }
      } else if (node.nodeType === 3) {
        if (!isIgnorableText(node)) prose.push(node);
        else if (prose.length) prose.push(node);
      }
      // comments / other node types are not readable text
    }
    flush();
  }

  function headingIn(root) {
    const headings = root.querySelectorAll('h1,h2,h3,h4,h5,h6');
    for (const h of headings) if (collapse(h.textContent)) return h;
    return null;
  }

  function demoteNotes(container) {
    // Route-level notes sit under their own section heading, so any authored
    // headings there start at H3 and never masquerade as station headings.
    container.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
      const level = Math.min(parseInt(h.tagName.slice(1), 10) + 2, 5);
      const replacement = document.createElement('h' + level);
      while (h.firstChild) replacement.appendChild(h.firstChild);
      h.replaceWith(replacement);
    });
  }

  function normalizeSubheadings(container) {
    // The station title is rendered as H2; deeper authored headings must stay
    // below it so a stop never introduces a second page-level or peer title.
    container.querySelectorAll('h1,h2').forEach((h) => {
      if (h.classList.contains('stop-title')) return;
      const replacement = document.createElement('h3');
      while (h.firstChild) replacement.appendChild(h.firstChild);
      h.replaceWith(replacement);
    });
  }

  /* Some manuscripts separate stops only with headings and no marker ids.
   Fall back to H2+ headings as station starts (the first heading stays the
   manuscript title / preamble). */
  function collectHeadingBlocks(root, blocks) {
    const headings = Array.from(root.querySelectorAll('h2,h3,h4,h5,h6'))
      .filter((h) => collapse(h.textContent));
    if (!headings.length) return;
    let prose = [];
    const flush = () => {
      if (prose.some((n) => !isIgnorableText(n))) blocks.push({ kind: 'prose', nodes: prose });
      prose = [];
    };
    const top = new Set(headings);
    for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === 1 && top.has(node)) {
        flush();
        blocks.push({ kind: 'station', node });
      } else if (node.nodeType === 3) {
        if (!isIgnorableText(node) || prose.length) prose.push(node);
      } else {
        prose.push(node);
      }
    }
    flush();
  }

  /* Build route stops from one imported document. Resolver is document-scoped:
   a marker name used by both manuscripts can never cross over to the other
   manuscript's same-named stop. */
  function parseDocument(source, label) {
    const frag = window.SafeHtml.parse(String(source == null ? '' : source));
    const root = document.createElement('div');
    root.appendChild(frag);
    const blocks = [];
    collectBlocks(root, blocks);
    if (!blocks.some((b) => b.kind === 'station')) {
      // Markerless manuscript: treat each H2+ heading as a station start.
      blocks.length = 0;
      collectHeadingBlocks(root, blocks);
    }

    const groups = [];
    let preamble = null;
    let current = null;
    for (const block of blocks) {
      if (block.kind === 'station') {
        current = { nodes: [block.node], order: groups.length };
        groups.push(current);
      } else if (block.nodes.length) {
        if (!current) {
          preamble = preamble || [];
          for (const n of block.nodes) preamble.push(n);
        } else {
          for (const n of block.nodes) current.nodes.push(n);
        }
      }
    }

    if (!groups.length) {
      return { stops: [], note: '', label };
    }

    const stops = [];
    for (const group of groups) {
      const raw = document.createElement('div');
      for (const n of group.nodes) raw.appendChild(n);
      const uid = makeUid();
      const markers = new Set();
      if (raw.hasAttribute('id')) markers.add(raw.getAttribute('id'));
      const dm = raw.getAttribute('data-marker');
      if (dm) markers.add(dm);
      raw.querySelectorAll('[id]').forEach((el) => markers.add(el.getAttribute('id')));
      raw.querySelectorAll('[data-marker]').forEach((el) => {
        if (el.getAttribute('data-marker')) markers.add(el.getAttribute('data-marker'));
      });

      // Pick the first heading as this stop's title and standardize it to an
      // H2 anchored at the stop's stable id.
      let heading = headingIn(raw);
      let title = heading ? collapse(heading.textContent) : '';
      if (heading) {
        const h2 = document.createElement('h2');
        h2.className = 'stop-title';
        h2.id = uid;
        h2.tabIndex = -1;
        while (heading.firstChild) h2.appendChild(heading.firstChild);
        heading.replaceWith(h2);
      } else {
        const firstText = collapse(raw.textContent).slice(0, 80);
        title = firstText || '未命名站点';
        const h2 = document.createElement('h2');
        h2.className = 'stop-title';
        h2.id = uid;
        h2.tabIndex = -1;
        h2.textContent = title;
        raw.insertBefore(h2, raw.firstChild);
      }
      if (!title) title = '未命名站点';
      normalizeSubheadings(raw);

      stops.push({
        uid,
        title,
        order: group.order,
        markers,
        raw,
        label
      });
    }

    // Marker name -> station occurrences, for resolving in-document links.
    const markerIndex = new Map();
    for (const stop of stops) {
      for (const name of stop.markers) {
        if (!markerIndex.has(name)) markerIndex.set(name, []);
        markerIndex.get(name).push(stop);
      }
    }

    function resolve(name, fromOrder) {
      const candidates = markerIndex.get(name);
      if (!candidates || !candidates.length) return null;
      // Prefer a later occurrence (the next station with that marker), then
      // the occurrence at the link's own station, else the first definition.
      let best = null;
      for (const c of candidates) if (c.order >= fromOrder) { best = c; break; }
      if (best) return best;
      for (const c of candidates) if (c.order === fromOrder) return c;
      return candidates[0];
    }

    function rewriteAnchors(container, fromOrder) {
      container.querySelectorAll('a').forEach((a) => {
        let keep = null;
        const href = a.getAttribute('href');
        if (href && href.charAt(0) === '#') {
          const target = resolve(href.slice(1), fromOrder);
          if (target) keep = '#' + target.uid;
        }
        if (keep) {
          a.setAttribute('href', keep);
          // Keep the uid identity on the link itself so keyboard activation
          // focuses the destination heading, not merely scrolls to it.
          a.setAttribute('data-stop-target', keep.slice(1));
        } else {
          // Off-site quotation or dangling pointer: keep the words, no jump.
          const parent = a.parentNode;
          while (a.firstChild) parent.insertBefore(a.firstChild, a);
          parent.removeChild(a);
        }
      });
    }

    // Rewrite each stop's local links and prefix residual ids so merged stops
    // can never address one another's interior markers.
    for (const stop of stops) {
      rewriteAnchors(stop.raw, stop.order);
      let i = 0;
      stop.raw.querySelectorAll('[id]').forEach((el) => {
        if (el === stop.raw.querySelector('.stop-title')) return;
        i += 1;
        el.id = stop.uid + '-' + i + '-' + cleanId(el.getAttribute('id'));
      });
      // The title heading may have carried data-marker; ids are now the API.
      stop.raw.querySelectorAll('[data-marker]').forEach((el) => el.removeAttribute('data-marker'));
      stop.bodyHtml = stop.raw.innerHTML;
      delete stop.raw;
    }

    let note = '';
    if (preamble) {
      const noteBox = document.createElement('div');
      for (const n of preamble) noteBox.appendChild(n);
      demoteNotes(noteBox);
      rewriteAnchors(noteBox, 0);
      noteBox.querySelectorAll('[id]').forEach((el) => {
        el.id = 'note-' + cleanId(el.getAttribute('id'));
      });
      noteBox.querySelectorAll('[data-marker]').forEach((el) => el.removeAttribute('data-marker'));
      note = noteBox.innerHTML;
    }

    return {
      label,
      note,
      stops: stops.map((s) => ({
        uid: s.uid,
        title: s.title,
        bodyHtml: s.bodyHtml,
        withheld: false,
        source: label
      }))
    };
  }

  function importManuscripts(docs) {
    // "256 KiB of manuscript text" is measured as UTF-8 bytes, matching the
    // decompressed-response accounting used for the script budget.
    const total = docs.reduce((n, d) => n + estimateBytes(String(d.text || '')), 0);
    if (total > MAX_IMPORT_BYTES) {
      throw new Error('两份稿件合计 ' + total + ' 字节，超过 256 KiB 上限');
    }
    const parts = [];
    let notes = [];
    for (const doc of docs) {
      if (!String(doc.text || '').trim()) continue;
      const parsed = parseDocument(doc.text, doc.label || '未命名稿件');
      if (!parsed.stops.length) {
        throw new Error((doc.label || '稿件') + ' 中没有找到站内标记');
      }
      parts.push(parsed);
      if (parsed.note) notes.push(parsed.note);
    }
    const stops = parts.flatMap((p) => p.stops);
    if (!stops.length) throw new Error('没有可用的站点');
    return { stops, notesHtml: notes.join('\n') };
  }

  // ------------------------------------------------------------- presentation
  function visibleStops(route) {
    return route.stops.filter((s) => !s.withheld);
  }

  function nextInfo(route) {
    // For each visible stop: its logical successor plus the next visible stop.
    const map = new Map();
    for (let i = 0; i < route.stops.length; i++) {
      const stop = route.stops[i];
      if (stop.withheld) continue;
      const logical = route.stops[i + 1] || null;
      let nextVisible = null;
      const withdrawn = [];
      for (let j = i + 1; j < route.stops.length; j++) {
        const cand = route.stops[j];
        if (cand.withheld) { withdrawn.push(cand); continue; }
        nextVisible = cand;
        break;
      }
      map.set(stop.uid, { logical, nextVisible, withdrawn });
    }
    return map;
  }

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function stopCueHtml(stop, info) {
    if (!info) return '';
    const parts = [];
    if (info.logical && info.logical.withheld) {
      for (const w of info.withdrawn) {
        parts.push(
          '<p class="cue-retained"><span class="cue-label">原定下一站</span> ' +
          '<strong>' + esc(w.title) + '</strong>（已撤下，指路说明保留）</p>'
        );
      }
    }
    const linkTarget = info.nextVisible;
    const linkHref = linkTarget ? '#' + esc(linkTarget.uid) : '';
    const linkText = linkTarget ? '下一站：' + esc(linkTarget.title) : '';
    parts.push('<div class="stop-nav">');
    if (linkTarget) {
      parts.push(
        '<a class="next-stop" data-stop-target="' + esc(linkTarget.uid) + '"' +
        ' href="' + linkHref + '">' + linkText + '</a>'
      );
    } else if (!info.logical) {
      parts.push('<span class="route-end-note">路线终点</span>');
    } else {
      parts.push('<span class="route-end-note">后续站点已撤下，路线至此结束</span>');
    }
    parts.push('</div>');
    return parts.join('');
  }

  function sectionHtml(stop, info) {
    return '<section class="stop" data-uid="' + esc(stop.uid) + '">' +
      stop.bodyHtml +
      stopCueHtml(stop, info) +
      '</section>';
  }

  /* Any in-document link whose target station is not printed (withdrawn or
   never present) is reduced to its words: the direction is retained, but the
   reader is never sent to a different same-named place. Remaining anchors are
   forced into the tab order and accessibility tree in case pasted markup tried
   to remove them. */
  function scrubLinks(html, visibleUids) {
    if (!html || !/[<]a/i.test(html)) return html;
    const box = document.createElement('div');
    box.innerHTML = html;
    box.querySelectorAll('a').forEach((a) => a.removeAttribute('tabindex'));
    box.querySelectorAll('a[href^="#"]').forEach((a) => {
      const uid = a.getAttribute('href').slice(1);
      if (visibleUids.has(uid)) return;
      const parent = a.parentNode;
      while (a.firstChild) parent.insertBefore(a.firstChild, a);
      parent.removeChild(a);
    });
    return box.innerHTML;
  }

  /* One fragment of HTML used verbatim for screen preview, route page and
   printed handout, so the three cannot drift apart. */
  function routeCoreHtml(route) {
    const stops = visibleStops(route);
    const infos = nextInfo(route);
    const visibleUids = new Set(stops.map((s) => s.uid));
    const out = [];
    out.push('<header class="route-head">');
    out.push('<h1 class="route-title" tabindex="-1">' + esc(route.title || '无障碍步行路线') + '</h1>');
    out.push(
      '<p class="route-meta">第 ' + esc(route.version || 1) + ' 版 · 共 ' +
      stops.length + ' 站' + (route.publishedLabel ? ' · ' + esc(route.publishedLabel) : '') + '</p>'
    );
    out.push('</header>');
    if (route.notesHtml) {
      out.push(
        '<aside class="route-notes" aria-labelledby="route-notes-heading">' +
        '<h2 class="route-notes-heading" id="route-notes-heading">路线说明</h2>' +
        scrubLinks(route.notesHtml, visibleUids) +
        '</aside>'
      );
    }
    for (const stop of stops) {
      const body = scrubLinks(stop.bodyHtml, visibleUids);
      out.push(sectionHtml({ ...stop, bodyHtml: body }, infos.get(stop.uid)));
    }
    out.push('<p class="route-end">全程结束</p>');
    return out.join('\n');
  }

  function outlineItems(route) {
    return visibleStops(route).map((s, i) => ({
      uid: s.uid, title: s.title, position: i + 1
    }));
  }

  function outlineHtml(route, opts) {
    const items = outlineItems(route);
    const parts = [];
    parts.push('<nav class="station-outline" aria-label="站点目录" id="station-outline-anchor">');
    parts.push('<p class="outline-head">站点目录 <span class="outline-hint">方向键浏览，回车到达</span></p>');
    parts.push('<ul role="list">');
    for (const it of items) {
      parts.push(
        '<li><a class="outline-link" href="#' + esc(it.uid) + '"' +
        ' data-stop-target="' + esc(it.uid) + '">' +
        '<span class="outline-num">第 ' + it.position + ' 站</span> ' +
        '<span class="outline-title">' + esc(it.title) + '</span></a></li>'
      );
    }
    parts.push('</ul>');
    parts.push('</nav>');
    return parts.join('');
  }

  // --------------------------------------------------------------- navigation
  // Jump to a target station heading, move focus there, and keep the URL hash
  // (without the browser's own jump so focus and scroll ordering is ours).
  function jumpTo(uid) {
    const target = document.getElementById(uid);
    if (!target) return false;
    if (location.hash !== '#' + uid) {
      try { history.replaceState(null, '', '#' + uid); } catch (err) { /* data: URL */ }
    }
    target.focus();
    target.scrollIntoView({ block: 'start', behavior: 'auto' });
    return true;
  }

  function attachStopNavigation(root) {
    root.addEventListener('click', (event) => {
      const link = event.target.closest('a[data-stop-target]');
      if (!link || !root.contains(link)) return;
      if (jumpTo(link.getAttribute('data-stop-target')) ) event.preventDefault();
    });
    // Every roster entry is directly reachable by Tab. The arrow-key handler
    // additionally home/end and next/prev within the list for faster travel.
    const nav = root.querySelector('.station-outline');
    if (nav) {
      nav.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' &&
            event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' &&
            event.key !== 'Home' && event.key !== 'End') return;
        const links = Array.from(nav.querySelectorAll('.outline-link'));
        const current = links.indexOf(document.activeElement);
        if (current < 0) return;
        let next = current;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = Math.min(current + 1, links.length - 1);
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = Math.max(current - 1, 0);
        else if (event.key === 'Home') next = 0;
        else next = links.length - 1;
        event.preventDefault();
        links[next].focus();
      });
    }
  }

  function focusFromHash(scope) {
    // Titles carry tabindex=-1 (focusable but not in the Tab order); fragment
    // navigation also focuses them so keyboard users land on the heading.
    const hash = (location.hash || '').replace(/^#/, '');
    if (!hash) return false;
    const target = document.getElementById(hash);
    if (!target) return false;
    const heading = target.closest('.stop-title') || target;
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
      heading.focus();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ storage
  function estimateBytes(str) {
    // UTF-8 byte count of a JSON-serialisable string, without allocating a Blob.
    return new TextEncoder().encode(str).length;
  }

  function storageBytes() {
    let total = 0;
    for (let i = 0; i < L.length; i++) {
      const key = L.key(i);
      total += estimateBytes(key) + estimateBytes(L.getItem(key) || '');
    }
    return total;
  }

  function readJSON(key, fallback) {
    try {
      const raw = L.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) { return fallback; }
  }

  function writeJSON(key, value) {
    try { L.setItem(key, JSON.stringify(value)); return true; }
    catch (err) { return false; }
  }

  function savePublished(route) {
    const snapshot = {
      routeId: route.routeId,
      version: route.version,
      title: route.title,
      publishedLabel: route.publishedLabel,
      notesHtml: route.notesHtml,
      stops: route.stops.map((s) => ({
        uid: s.uid, title: s.title, bodyHtml: s.bodyHtml,
        withheld: !!s.withheld, source: s.source
      }))
    };
    const previous = readJSON(KEYS.current, null);
    writeJSON(KEYS.previous, previous);
    if (!writeJSON(KEYS.current, snapshot)) {
      // Snapshot itself exceeded the quota: shed archived handouts, then retry.
      while (!writeJSON(KEYS.current, snapshot) && readJSON(KEYS.handouts, []).length) {
        const handouts = readJSON(KEYS.handouts, []);
        writeJSON(KEYS.handouts, handouts.slice(1));
      }
    }
    prune();
    return snapshot;
  }

  function loadPublished() {
    return readJSON(KEYS.current, null);
  }

  function loadPrevious() {
    return readJSON(KEYS.previous, null);
  }

  function prune() {
    // Keep the newest two publications and old handouts while under 4 MiB.
    let budget = MAX_STORE_BYTES - 16 * 1024;
    const current = L.getItem(KEYS.current);
    const previous = L.getItem(KEYS.previous);
    budget -= estimateBytes(KEYS.current) + estimateBytes(current || '');
    budget -= estimateBytes(KEYS.previous) + estimateBytes(previous || '');
    let handouts = readJSON(KEYS.handouts, []);
    const kept = [];
    for (let i = handouts.length - 1; i >= 0; i--) {
      const entry = handouts[i];
      const size = estimateBytes(JSON.stringify(entry));
      if (size <= budget) { kept.unshift(entry); budget -= size; }
    }
    if (kept.length !== handouts.length) writeJSON(KEYS.handouts, kept);
  }

  function saveHandout(route, html, label) {
    const entry = {
      id: 'ho-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      createdAt: new Date().toISOString(),
      version: route.version || 0,
      label: label || '',
      orderUids: route.stops.map((s) => s.uid),
      html
    };
    let handouts = readJSON(KEYS.handouts, []);
    handouts.push(entry);
    // If the quota rejects the whole set, drop the oldest snapshots until it fits.
    if (!writeJSON(KEYS.handouts, handouts)) {
      while (handouts.length > 1 && !writeJSON(KEYS.handouts, handouts.slice(1))) {
        handouts = handouts.slice(1);
      }
    }
    prune();
    return entry;
  }

  function listHandouts() {
    return readJSON(KEYS.handouts, []);
  }

  // ------------------------------------------------------------------- handout
  const PRINT_CSS = [
    '@page { margin: 18mm; }',
    'html { color: #1c1c1c; background: #fff; }',
    'body { font: 11.5pt/1.5 system-ui, "Noto Sans SC", sans-serif; margin: 0; }',
    '.route-head h1 { font-size: 19pt; margin: 0 0 6pt; }',
    '.route-meta { color: #555; font-size: 9pt; margin: 0 0 14pt; }',
    '.route-notes { border-left: 3pt solid #666; padding-left: 10pt; margin-bottom: 14pt; }',
    '.route-notes-heading { font-size: 13pt; margin: 0 0 5pt; }',
    '.stop { break-inside: avoid; margin-bottom: 16pt; }',
    '.stop-title { font-size: 14pt; margin: 0 0 6pt; border-bottom: 1pt solid #bbb; padding-bottom: 3pt; }',
    '.stop-body ul, .stop-body ol { padding-left: 18pt; }',
    '.stop-nav { margin-top: 6pt; font-size: 10pt; color: #333; }',
    '.cue-retained { color: #444; }',
    '.cue-label { font-weight: 600; }',
    'a { color: inherit; text-decoration: underline; }',
    '.route-end { text-align: center; color: #555; margin-top: 18pt; }'
  ].join('\n');

  function handoutHtml(route) {
    return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>' + esc((route.title || '无障碍步行路线') + ' · 讲义') + '</title>' +
      '<style>' + PRINT_CSS + '</style></head><body>' +
      routeCoreHtml(route) +
      '</body></html>\n';
  }

  // --------------------------------------------------------------- route model
  function buildRoute(stops, notesHtml, prior) {
    return {
      routeId: (prior && prior.routeId) || 'route-' + Math.random().toString(36).slice(2, 8),
      version: prior ? (prior.version || 0) + 1 : 1,
      title: '无障碍步行路线',
      notesHtml: notesHtml || '',
      stops
    };
  }

  function draftFromPublished(snapshot) {
    if (!snapshot) return null;
    return {
      routeId: snapshot.routeId,
      version: snapshot.version,
      title: snapshot.title || '无障碍步行路线',
      notesHtml: snapshot.notesHtml || '',
      publishedLabel: snapshot.publishedLabel,
      stops: snapshot.stops.map((s) => ({
        uid: s.uid, title: s.title, bodyHtml: s.bodyHtml,
        withheld: !!s.withheld, source: s.source
      }))
    };
  }

  // -------------------------------------------------------------------- demo
  function demoManuscripts() {
    const make = (name, base, count) => {
      const rows = [];
      rows.push('<h1>' + name + '导览首页</h1>');
      rows.push('<p>本稿件介绍' + name + '的步行路线。请注意保留现场可读文字。</p>');
      for (let i = 0; i < count; i++) {
        const marker = i === 0 ? 'entry' : 'way-' + i;
        const title = i === 0 ? '入口' : '第 ' + (i + 1) + ' 站 · ' + name + ' ' + (i + 1);
        rows.push('<h2 id="' + marker + '">' + title + '</h2>');
        rows.push('<p>沿无障碍通道前行，留意地面标识。第 ' + (i + 1) + ' 处休息点在右侧。</p>');
        if (i % 4 === 1) {
          rows.push('<ul><li>轮椅可通行</li><li>有语音提示</li></ul>');
        }
        if (i === 0) {
          rows.push('<p><a href="#way-2">前往第 3 站的内部指引</a>，或参考 <a href="https://example.org/guide">外部资料</a>。</p>');
        } else {
          rows.push('<p><a href="#' + marker + '">本站标记</a> · <a href="#way-' + Math.min(i + 1, count - 1) + '">后续站点指路</a></p>');
        }
      }
      return rows.join('\n');
    };
    return [
      { label: '甲社区原稿', text: make('甲社区', 0, 15) },
      { label: '乙社区原稿', text: make('乙社区', 100, 15) }
    ];
  }

  window.RouteEngine = {
    importManuscripts,
    parseDocument,
    routeCoreHtml,
    outlineHtml,
    outlineItems,
    attachStopNavigation,
    focusFromHash,
    savePublished,
    loadPublished,
    loadPrevious,
    saveHandout,
    listHandouts,
    handoutHtml,
    buildRoute,
    draftFromPublished,
    storageBytes,
    visibleStops,
    estimateBytes,
    demoManuscripts,
    MAX_IMPORT_BYTES,
    MAX_STORE_BYTES
  };
})();
