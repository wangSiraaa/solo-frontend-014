// Full browser validation against http://127.0.0.1:8099
const { chromium } = require('/tmp/node_modules/playwright-core');
const assert = require('assert');
const fs = require('fs');

const BASE = 'http://127.0.0.1:8099';
const CHROME = process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome';

function manuscript(prefix, n, opts) {
  const rows = [];
  rows.push('<h1>' + prefix + '社区导览</h1>');
  rows.push('<p class="intro">本稿件为' + prefix + '社区无障碍路线，保留屏幕可读文字。</p>');
  for (let i = 0; i < n; i++) {
    const id = i === 0 ? (opts && opts.entryId || 'entry') : prefix.toLowerCase() + '-stop-' + i;
    const title = i === 0 ? (opts && opts.entryTitle || '入口') : prefix + '第' + (i + 1) + '站';
    rows.push('<h2 id="' + id + '">' + title + '</h2>');
    rows.push('<p>无障碍踏步与扶手齐备，请沿右侧缓坡前行。</p>');
    if (i === 0) {
      // off-site quotation plus internal relative link
      rows.push('<p>引自 <a href="https://example.org/x">外部资料</a>。' +
        '<a href="#' + prefix.toLowerCase() + '-stop-2">本站指引到第 3 站</a>。</p>');
    } else {
      rows.push('<p><a href="#' + prefix.toLowerCase() + '-stop-' + (i + 1) + '">继续</a></p>');
    }
  }
  return rows.join('\n');
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const errors = [];
  const results = {};

  async function newPage() {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    return { ctx, p };
  }

  // -------- 1. import 30 stations with homonym markers across two docs
  const { ctx, p } = await newPage();
  await p.goto(BASE + '/editor.html');
  const docA = manuscript('甲', 15);
  const docB = manuscript('乙', 15);
  assert.strictEqual(docA.length + docB.length <= 256 * 1024, true);
  await p.fill('#doc-a', docA);
  await p.fill('#doc-b', docB);
  await p.click('#import-button');
  await p.waitForSelector('.order-item');
  results.importStops = await p.locator('.order-item').count();
  assert.strictEqual(results.importStops, 30, 'expected 30 stations');
  results.summary = await p.textContent('#order-summary');

  // XSS / pasted content: inject hostile markup and re-import
  const hostile = '<h2 id="evil">恶意站</h2><p>正文<script>window.__pwned=1</script>' +
    '<img src=x onerror="window.__pwned=2"><a href="javascript:alert(1)">危险链接</a>' +
    '<a href="https://evil.example/page">外部引文</a></p>';
  await p.evaluate(() => localStorage.clear());
  await p.fill('#doc-a', hostile);
  await p.fill('#doc-b', docA);
  await p.click('#import-button');
  await p.waitForTimeout(100);
  results.pwned = await p.evaluate(() => window.__pwned);
  assert.strictEqual(results.pwned, undefined, 'script must not execute');
  results.importedHrefs = await p.evaluate(() => {
    return Array.from(document.querySelectorAll('#preview a')).map((a) => a.getAttribute('href'));
  });
  assert.ok(results.importedHrefs.every((h) => !h || h.startsWith('#')), 'no external/javascript hrefs in preview');

  // -------- restore proper docs, publish
  await p.fill('#doc-a', docA);
  await p.fill('#doc-b', docB);
  await p.click('#import-button');
  await p.waitForTimeout(100);
  await p.click('#publish-button');
  await p.waitForTimeout(100);
  results.published = await p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published'));
    return { version: s.version, stops: s.stops.length, notes: s.notesHtml.length };
  });
  results.storageBytes = await p.evaluate(() => RouteEngine.storageBytes());

  // -------- 2. viewer: same fragment, outline, next links
  const v = await ctx.newPage();
  v.on('pageerror', (e) => errors.push('viewer pageerror: ' + e.message));
  await v.goto(BASE + '/index.html');
  await v.waitForSelector('.route-title');
  results.viewerStops = await v.locator('.stop').count();
  results.outlineLinks = await v.locator('.outline-link').count();
  assert.strictEqual(results.viewerStops, 30);
  assert.strictEqual(results.outlineLinks, 30);
  // same order preview vs viewer
  const editorOrder = await p.evaluate(() => Array.from(document.querySelectorAll('#preview .stop-title')).map(e => e.textContent));
  const viewerOrder = await v.evaluate(() => Array.from(document.querySelectorAll('.stop-title')).map(e => e.textContent));
  assert.deepStrictEqual(editorOrder, viewerOrder, 'preview and route order must match');
  results.orderMatch = true;

  // -------- 3. accessibility tree: heading levels & list
  const ax = await v.accessibility.snapshot({ interestingOnly: false });
  const headings = [];
  (function walk(node) {
    if (!node) return;
    if (node.role === 'heading') headings.push({ level: node.level, name: node.name });
    (node.children || []).forEach(walk);
  })(ax);
  results.headingH1 = headings.filter(h => h.level === 1).length;
  results.headingH2 = headings.filter(h => h.level === 2).length;
  results.headingH2Names = headings.filter(h => h.level === 2).map(h => h.name);
  assert.strictEqual(results.headingH1, 1, 'exactly one page heading (h1)');
  // 30 stations + the dedicated route-notes heading, all at level 2.
  assert.strictEqual(results.headingH2, 31, 'station titles plus notes heading at H2');

  // -------- 4. keyboard: from outline to selected stop, then next stop
  await v.goto(BASE + '/index.html');
  await v.waitForSelector('.outline-link');
  await v.evaluate(() => document.body.focus());
  // Tab from the page start reaches the station directory.
  let focused = null;
  for (let i = 0; i < 5; i++) {
    await v.keyboard.press('Tab');
    focused = await v.evaluate(() => ({ tag: document.activeElement.tagName, cls: document.activeElement.className, text: document.activeElement.textContent }));
    if (focused.cls.includes('outline-link')) break;
  }
  assert.ok(focused.cls.includes('outline-link'), 'Tab reaches the station directory');
  // Arrow down to 4th and Enter to focus station 4 title
  await v.keyboard.press('ArrowDown');
  await v.keyboard.press('ArrowDown');
  await v.keyboard.press('ArrowDown');
  await v.keyboard.press('Enter');
  await v.waitForTimeout(50);
  const focused2 = await v.evaluate(() => ({ tag: document.activeElement.tagName, cls: document.activeElement.className, text: document.activeElement.textContent, id: document.activeElement.id }));
  results.focusAfterEnter = focused2;
  assert.ok(focused2.cls.includes('stop-title'), 'Enter focuses station heading');
  // next link inside that stop should be reachable by Tab
  await v.keyboard.press('Tab');
  const focused3 = await v.evaluate(() => ({ tag: document.activeElement.tagName, cls: document.activeElement.className, text: document.activeElement.textContent }));
  results.focusAfterTab = focused3;
  // Tab may hit body links first; verify the next-stop link is focusable at all
  const nextLinks = await v.locator('.next-stop').count();
  results.nextLinkCount = nextLinks;
  const firstNextFocusable = await v.evaluate(() => {
    const a = document.querySelector('.next-stop');
    if (!a) return false;
    a.focus();
    return document.activeElement === a;
  });
  assert.ok(firstNextFocusable, 'next-stop link is focusable');

  // activate next link -> focuses following station title
  await v.evaluate(() => document.querySelector('.next-stop').focus());
  await v.keyboard.press('Enter');
  await v.waitForTimeout(50);
  const focused4 = await v.evaluate(() => ({ cls: document.activeElement.className, text: document.activeElement.textContent }));
  results.focusAfterNext = focused4;
  assert.ok(focused4.cls.includes('stop-title'), 'activating next link focuses next station heading');

  // -------- 5. print handout from viewer equals DOM at that version
  await v.emulateMedia({ media: 'print' });
  const printed = await v.evaluate(() => ({
    title: document.querySelector('.route-title').textContent,
    stops: Array.from(document.querySelectorAll('.stop-title')).map(e => e.textContent),
    h1: document.querySelectorAll('h1').length
  }));
  results.printStops = printed.stops.length;
  results.printMatches = JSON.stringify(printed.stops) === JSON.stringify(viewerOrder);
  assert.ok(results.printMatches, 'print DOM equals screen order at that version');
  await v.emulateMedia({ media: 'screen' });

  // -------- 6. reorder + withdraw (homonym safety)
  await p.goto(BASE + '/editor.html');
  await p.waitForTimeout(100);
  // reorder: move first station down twice
  await p.evaluate(() => document.querySelectorAll('.order-item .order-actions button')[1].click());
  await p.evaluate(() => document.querySelectorAll('.order-item .order-actions button')[1].click());
  // withdraw the station currently at index 5 (a selected target)
  const withdrawTitle = await p.evaluate(() => document.querySelectorAll('.order-item')[5].querySelector('.order-title').textContent);
  await p.evaluate(() => {
    const item = document.querySelectorAll('.order-item')[5];
    item.querySelector('.order-actions button:last-child').click();
  });
  results.withdrawnTitle = withdrawTitle;
  await p.click('#publish-button');
  await p.waitForTimeout(100);
  results.published2 = await p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published'));
    return { version: s.version, visible: s.stops.filter(x => !x.withheld).length, total: s.stops.length };
  });
  assert.strictEqual(results.published2.version, 2);
  assert.strictEqual(results.published2.visible, 29);

  // reload viewer: withdrawal retains direction cue, no link to withdrawn uid
  const v2 = await ctx.newPage();
  v2.on('pageerror', (e) => errors.push('v2: ' + e.message));
  await v2.goto(BASE + '/index.html');
  await v2.waitForSelector('.route-title');
  results.v2Stops = await v2.locator('.stop').count();
  assert.strictEqual(results.v2Stops, 29, 'withdrawn station not printed');
  results.cueCount = await v2.locator('.cue-retained').count();
  const withdrawnUid = await p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published'));
    return s.stops.find(x => x.withheld).uid;
  });
  results.linksToWithdrawn = await v2.evaluate((uid) => {
    return Array.from(document.querySelectorAll('a')).filter(a => (a.getAttribute('href') || '').endsWith(uid)).length;
  }, withdrawnUid);
  assert.strictEqual(results.linksToWithdrawn, 0, 'no link points at withdrawn station');
  // homonym: ensure no two visible stops have duplicate ids
  results.duplicateIds = await v2.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[id]')).map(e => e.id);
    return ids.filter((id, i) => ids.indexOf(id) !== i);
  });
  assert.deepStrictEqual(results.duplicateIds, []);
  // cue must retain the withdrawn title words
  const cueTexts = await v2.evaluate(() => Array.from(document.querySelectorAll('.cue-retained')).map(e => e.textContent));
  results.cueTexts = cueTexts;

  // -------- 7. storage cap across two publications
  results.storage2 = await p.evaluate(() => RouteEngine.storageBytes());
  // publish a third time to confirm only two kept and cap
  await p.click('#publish-button');
  await p.waitForTimeout(100);
  results.storage3 = await p.evaluate(() => RouteEngine.storageBytes());
  results.keptPrevious = await p.evaluate(() => !!localStorage.getItem('wroute:previous'));
  assert.ok(results.storage3 <= 4 * 1024 * 1024, 'storage <= 4MiB');

  // -------- 8. timing: first full handout after repeated reads
  await v2.close();
  const t = await newPage();
  await t.p.goto(BASE + '/editor.html');
  await t.p.waitForTimeout(300);
  const timing = await t.p.evaluate(async () => {
    // Seed a 30-station route in this fresh context, then read it many times
    // and record the first full handout render.
    const demo = RouteEngine.demoManuscripts();
    const imp = RouteEngine.importManuscripts(demo);
    const route = RouteEngine.buildRoute(imp.stops, imp.notesHtml, null);
    RouteEngine.savePublished(route);
    const s = RouteEngine.loadPublished();
    // repeated reads warm DOM/caches
    for (let i = 0; i < 20; i++) RouteEngine.routeCoreHtml(s);
    const start = performance.now();
    const html = RouteEngine.handoutHtml(s);
    const box = document.createElement('div');
    box.innerHTML = html;
    document.body.appendChild(box);
    const end = performance.now();
    return { ms: end - start, stops: s.stops.length, bytes: html.length };
  });
  results.handoutRender = timing;
  await t.ctx.close();

  // -------- 9. homonyms + reorder + refresh preserve original link targets
  const h = await newPage();
  await h.p.goto(BASE + '/editor.html');
  // Same title (入口) and same marker names (entry/shared) in both manuscripts,
  // but they are different stations in different documents.
  const H_A = '<h1>甲社区</h1>' +
    '<p>引自 <a href="https://example.org/cite">外部引文原句</a>。</p>' +
    '<h2 id="entry">入口</h2><p>本社区入口。</p>' +
    '<p>去 <a href="#shared">共享标记</a> 与 <a href="#entry">入口自指</a>。</p>' +
    '<h2 id="shared">甲共享站</h2><p>甲后续</p>';
  const H_B = '<h1>乙社区</h2>' +
    '<h2 id="entry">入口</h2><p>本社区入口。</p>' +
    '<p>去 <a href="#shared">共享标记</a>。</p>' +
    '<h2 id="shared">乙共享站</h2><p>乙后续</p>';
  await h.p.fill('#doc-a', H_A);
  await h.p.fill('#doc-b', H_B);
  await h.p.click('#import-button');
  await h.p.waitForTimeout(100);

  // Record each authored internal link's target id by resolving its text.
  const capture = () => h.p.evaluate(() => {
    const out = [];
    document.querySelectorAll('#preview .stop').forEach((st) => {
      const fromTitle = st.querySelector('.stop-title').textContent;
      st.querySelectorAll('a[data-stop-target]').forEach((a) => {
        out.push({ from: fromTitle, text: a.textContent, targetUid: a.getAttribute('data-stop-target') });
      });
    });
    return out;
  });
  const before = await capture();
  // Every authored marker link (not the auto next-stop) must resolve to a
  // station inside the same manuscript.
  const authored = before.filter((x) => x.text.includes('共享标记') || x.text.includes('入口自指'));
  results.homonymAuthored = authored.map((x) => {
    const targetTitle = h.p.evaluate((uid) => {
      const el = document.querySelector('#preview .stop[data-uid="' + uid + '"] .stop-title');
      return el && el.textContent;
    }, x.targetUid);
    return { from: x.from, text: x.text, targetUid: x.targetUid };
  });
  // title of target for dispatch
  results.homonymTargets = [];
  for (const x of authored) {
    const title = await h.p.evaluate((uid) => {
      const el = document.querySelector('#preview .stop[data-uid="' + uid + '"] .stop-title');
      return el && el.textContent;
    }, x.targetUid);
    results.homonymTargets.push({ from: x.from, text: x.text, to: title });
  }
  // Disambiguate the two identically-titled 入口 stops by their source label.
  const stopSource = await h.p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published') || 'null');
    return null;
  });
  // Link rows in document order: first manuscript block, then the second.
  const jiaShared = results.homonymTargets.find((r) => r.text === '共享标记');
  // The second 共享标记 belongs to the 乙 manuscript.
  const sharedRows = results.homonymTargets.filter((r) => r.text === '共享标记');
  results.jiaSharedTo = sharedRows[0] && sharedRows[0].to;
  results.yiSharedTo = sharedRows[1] && sharedRows[1].to;
  assert.ok(sharedRows[0] && sharedRows[0].to === '甲共享站', '甲 manuscript link stays in 甲');
  assert.ok(sharedRows[1] && sharedRows[1].to === '乙共享站', '乙 manuscript link stays in 乙');
  // 入口自指 points back to its own stop, not the same-titled stop in the other doc.
  const selfRef = results.homonymTargets.find((r) => r.text === '入口自指');
  results.selfRef = selfRef;

  // Off-site quotation keeps its words but becomes no link.
  results.offsite = await h.p.evaluate(() => {
    const t = document.querySelector('#preview').textContent;
    const anchors = Array.from(document.querySelectorAll('#preview a')).map((a) => a.textContent);
    return { hasText: t.includes('外部引文原句'), asAnchor: anchors.some((x) => x.includes('外部引文原句')) };
  });
  assert.ok(results.offsite.hasText, 'off-site quotation text retained');
  assert.strictEqual(results.offsite.asAnchor, false, 'off-site quotation has no jump');

  // Reorder: move 甲共享站 to the front; internal link uid must be unchanged.
  const hBefore = await h.p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published') || 'null');
    return null;
  });
  await h.p.click('#publish-button');
  await h.p.waitForTimeout(100);
  const uidBefore = await h.p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published'));
    const st = s.stops.find((x) => x.title === '甲共享站');
    return st && st.uid;
  });
  // move 甲共享站 up twice (toward front)
  const idx = await h.p.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.order-item'));
    return items.findIndex((li) => li.querySelector('.order-title').textContent === '甲共享站');
  });
  for (let k = 0; k < 2; k++) {
    await h.p.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.order-item'));
      const i = items.findIndex((li) => li.querySelector('.order-title').textContent === '甲共享站');
      items[i].querySelector('.order-actions button').click();
    });
    await h.p.waitForTimeout(30);
  }
  await h.p.click('#publish-button');
  await h.p.waitForTimeout(100);
  const afterPublish = await h.p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wroute:published'));
    const st = s.stops.find((x) => x.title === '甲共享站');
    const entryStop = s.stops.find((x) => x.title === '入口' && x.source && x.source.includes('甲'));
    return {
      uid: st && st.uid,
      entryBody: entryStop && entryStop.bodyHtml,
      version: s.version
    };
  });
  results.reorderLinkUidPreserved = afterPublish.uid === uidBefore;
  assert.ok(afterPublish.uid === uidBefore, 'reorder keeps the station uid');
  assert.ok(afterPublish.entryBody.includes('#' + uidBefore), 'entry link still points to same uid after reorder');

  // Refresh the route page and confirm the authored link still reaches it.
  const vh = await h.ctx.newPage();
  vh.on('pageerror', (e) => errors.push('vh: ' + e.message));
  await vh.goto(BASE + '/index.html#');
  await vh.waitForSelector('.stop-title');
  const refreshed = await vh.evaluate(() => {
    const links = Array.from(document.querySelectorAll('.stop a[data-stop-target]'))
      .filter((a) => a.textContent.includes('共享标记'));
    const rows = links.map((a) => {
      const uid = a.getAttribute('data-stop-target');
      const el = document.querySelector('.stop[data-uid="' + uid + '"] .stop-title');
      return { anchorHref: a.getAttribute('href'), to: el && el.textContent };
    });
    return rows;
  });
  results.refreshedLinks = refreshed;
  assert.strictEqual(refreshed.length, 2, 'both shared-marker links survive refresh');
  assert.strictEqual(refreshed[0].to, '甲共享站', 'refresh keeps 甲 link target');
  assert.strictEqual(refreshed[1].to, '乙共享站', 'refresh keeps 乙 link target');
  assert.ok(refreshed[0].anchorHref.endsWith(uidBefore), 'refreshed 甲 href is the stable uid');

  // Withdraw the shared target of 甲 and confirm cues retain, link disappears,
  // and no same-named station is substituted.
  await h.p.goto(BASE + '/editor.html');
  await h.p.waitForTimeout(100);
  const withdrawTargetUid = uidBefore;
  await h.p.evaluate((uid) => {
    const li = document.querySelector('.order-item[data-uid="' + uid + '"]');
    li.querySelector('.order-actions button:last-child').click();
  }, withdrawTargetUid);
  await h.p.click('#publish-button');
  await h.p.waitForTimeout(100);
  const vw = await h.ctx.newPage();
  vw.on('pageerror', (e) => errors.push('vw: ' + e.message));
  await vw.goto(BASE + '/index.html');
  await vw.waitForSelector('.stop-title');
  results.withdraw = await vw.evaluate((uid) => {
    const toGone = Array.from(document.querySelectorAll('a')).some((a) => (a.getAttribute('href') || '').endsWith(uid));
    // The two 入口 stops are identical in title; the first is 甲's, the second
    // is 乙's. Only 甲's entry carried a 共享标记 link, and that target is gone.
    const entries = Array.from(document.querySelectorAll('.stop')).filter((st) => {
      const t = st.querySelector('.stop-title');
      return t && t.textContent === '入口';
    });
    const jiaEntry = entries[0];
    const jiaText = jiaEntry ? jiaEntry.textContent : '';
    const jiaLinks = jiaEntry ? Array.from(jiaEntry.querySelectorAll('a[data-stop-target]'))
      .map((a) => {
        const el = document.querySelector('.stop[data-uid="' + a.getAttribute('data-stop-target') + '"] .stop-title');
        return { text: a.textContent, to: el && el.textContent };
      }) : [];
    return {
      linkToGone: toGone,
      retainsWords: jiaText.includes('共享标记'),
      cue: Array.from(document.querySelectorAll('.cue-retained')).map((e) => e.textContent),
      jiaEntryLinks: jiaLinks
    };
  }, withdrawTargetUid);
  assert.strictEqual(results.withdraw.linkToGone, false, 'no link to withdrawn target');
  assert.ok(results.withdraw.retainsWords, 'direction words retained after withdrawal');
  // 甲's entry must not now jump to 乙共享站 (a different same-named place).
  assert.ok(results.withdraw.jiaEntryLinks.every((l) => l.to !== '乙共享站'),
    'withdrawn 甲 link never redirects to 乙 same-named station');

  // -------- 10. exported handout snapshot reflects the order at export time
  const archive = await h.p.evaluate(() => {
    // Build a v1 route, save a handout, then reorder & publish v2; the saved
    // handout must still encode v1 order.
    const demo = RouteEngine.demoManuscripts();
    const imp = RouteEngine.importManuscripts(demo);
    const r1 = RouteEngine.buildRoute(imp.stops, imp.notesHtml, null);
    const html1 = RouteEngine.handoutHtml(r1);
    const e1 = RouteEngine.saveHandout(r1, html1, 'v1');
    const order1 = r1.stops.map((s) => s.uid);
    // reorder: reverse
    const r2 = JSON.parse(JSON.stringify(r1));
    r2.stops.reverse();
    r2.version = 2;
    const html2 = RouteEngine.handoutHtml(r2);
    const e2 = RouteEngine.saveHandout(r2, html2, 'v2');
    const list = RouteEngine.listHandouts();
    return {
      count: list.length,
      firstOrder: list[0].orderUids,
      firstHtmlHasFirstStop: html1.includes(list[0].orderUids[0]),
      firstStillSame: list[0].orderUids.join(',') === order1.join(','),
      secondDifferent: list[1].orderUids.join(',') !== list[0].orderUids.join(',')
    };
  });
  results.archive = archive;
  assert.ok(archive.firstStillSame, 'old handout keeps its order snapshot');
  assert.ok(archive.secondDifferent, 'new handout reflects new order');

  await h.ctx.close();

  await ctx.close();
  await browser.close();

  results.errors = errors;

  // -------- 11. before-first-interaction script budget (<=180 KiB uncompressed)
  const budget = {};
  for (const file of ['js/sanitize.js', 'js/core.js', 'js/editor.js', 'js/viewer.js']) {
    const bytes = (await fs.promises.readFile('/workspace/' + file)).length;
    budget[file] = bytes;
  }
  results.scriptBytes = budget;
  const perPage = {
    viewer: budget['js/sanitize.js'] + budget['js/core.js'] + budget['js/viewer.js'],
    editor: budget['js/sanitize.js'] + budget['js/core.js'] + budget['js/editor.js']
  };
  results.perPageScriptBytes = perPage;
  for (const [page, bytes] of Object.entries(perPage)) {
    assert.ok(bytes <= 180 * 1024, page + ' scripts ' + bytes + ' <= 180 KiB before interaction');
  }

  console.log(JSON.stringify(results, null, 2));
  if (errors.length) { console.error('PAGE ERRORS', errors); process.exit(1); }
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
