(function () {
  'use strict';
  const E = window.RouteEngine;
  const $ = (id) => document.getElementById(id);

  const state = {
    draft: null,       // working route (order may be changed, stops withheld)
    published: null,   // last published snapshot (for versioning / labels)
    importSource: null
  };

  function notice(el, message, isError) {
    el.hidden = !message;
    el.textContent = message || '';
    el.classList.toggle('error', !!isError);
  }

  function safeSetPreview(html) {
    // Preview and handout are the same fragment; innerHTML here is built by
    // RouteEngine from already-sanitised stop bodies, never from raw paste.
    $('preview').innerHTML = html;
  }

  function renderPreview() {
    if (!state.draft) {
      $('preview').innerHTML = '<p class="route-end-note">导入两份稿件后在此预览路线。</p>';
      return;
    }
    safeSetPreview(E.routeCoreHtml(state.draft));
    E.attachStopNavigation($('preview'));
  }

  function renderOrder() {
    const list = $('order-list');
    list.innerHTML = '';
    if (!state.draft || !state.draft.stops.length) {
      $('order-summary').textContent = '尚未导入站点。';
      $('publish-button').disabled = true;
      $('handout-button').disabled = true;
      return;
    }
    const stops = state.draft.stops;
    const visible = stops.filter((s) => !s.withheld).length;
    $('order-summary').textContent =
      '共 ' + stops.length + ' 站，其中 ' + visible + ' 站可见。用上下按钮调序，撤站可从预览中移除目标站点。';
    $('publish-button').disabled = false;
    $('handout-button').disabled = false;

    stops.forEach((stop, index) => {
      const li = document.createElement('li');
      li.className = 'order-item';
      li.dataset.withheld = stop.withheld ? 'true' : 'false';
      li.dataset.uid = stop.uid;

      const num = document.createElement('span');
      num.className = 'order-num';
      num.textContent = stop.withheld ? '—' : ('第 ' + (index + 1));

      const titleWrap = document.createElement('span');
      const title = document.createElement('span');
      title.className = 'order-title';
      title.textContent = stop.title;
      const meta = document.createElement('span');
      meta.className = 'order-meta';
      meta.textContent = (stop.source || '') + (stop.withheld ? ' · 已撤下' : '');
      titleWrap.appendChild(title);
      titleWrap.appendChild(meta);
      if (stop.withheld) {
        const tag = document.createElement('span');
        tag.className = 'withheld-tag';
        tag.textContent = '（已撤下，指路说明保留）';
        titleWrap.appendChild(tag);
      }

      const actions = document.createElement('span');
      actions.className = 'order-actions';
      const up = document.createElement('button');
      up.type = 'button'; up.className = 'secondary'; up.textContent = '上移';
      up.disabled = index === 0;
      up.addEventListener('click', () => move(index, -1));
      up.setAttribute('aria-label', '上移「' + stop.title + '」');
      const down = document.createElement('button');
      down.type = 'button'; down.className = 'secondary'; down.textContent = '下移';
      down.disabled = index === stops.length - 1;
      down.addEventListener('click', () => move(index, 1));
      down.setAttribute('aria-label', '下移「' + stop.title + '」');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = stop.withheld ? 'secondary' : 'danger';
      toggle.textContent = stop.withheld ? '恢复' : '撤下';
      toggle.setAttribute('aria-label', (stop.withheld ? '恢复' : '撤下') + '「' + stop.title + '」');
      toggle.addEventListener('click', () => toggleWithheld(stop.uid));
      actions.appendChild(up); actions.appendChild(down); actions.appendChild(toggle);

      li.appendChild(num);
      li.appendChild(titleWrap);
      li.appendChild(actions);
      list.appendChild(li);
    });
  }

  function move(index, delta) {
    const stops = state.draft.stops;
    const target = index + delta;
    if (target < 0 || target >= stops.length) return;
    const [item] = stops.splice(index, 1);
    stops.splice(target, 0, item);
    renderOrder();
    renderPreview();
    // Keep keyboard focus on the moved station's control.
    const itemEl = $('order-list').querySelector('[data-uid="' + item.uid + '"]');
    if (itemEl) {
      const btn = itemEl.querySelectorAll('.order-actions button');
      const want = delta < 0 ? btn[0] : btn[1];
      if (want && !want.disabled) want.focus();
      else itemEl.querySelector('.order-actions button:last-child').focus();
    }
  }

  function toggleWithheld(uid) {
    const stop = state.draft.stops.find((s) => s.uid === uid);
    if (!stop) return;
    stop.withheld = !stop.withheld;
    renderOrder();
    renderPreview();
    const itemEl = $('order-list').querySelector('[data-uid="' + uid + '"]');
    if (itemEl) itemEl.querySelector('.order-actions button:last-child').focus();
  }

  function importDocs(docs) {
    const result = E.importManuscripts(docs);
    state.draft = E.buildRoute(result.stops, result.notesHtml, null);
    renderOrder();
    renderPreview();
    notice($('import-notice'), '已导入 ' + result.stops.length + ' 站。');
  }

  // --------------------------------------------------------------- file reads
  function wireFile(inputId, textareaId) {
    $(inputId).addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => { $(textareaId).value = String(reader.result || ''); };
      reader.onerror = () => notice($('import-notice'), '读取文件失败', true);
      reader.readAsText(file, 'utf-8');
    });
  }
  wireFile('file-a', 'doc-a');
  wireFile('file-b', 'doc-b');

  $('import-form').addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      importDocs([
        { label: '甲社区原稿', text: $('doc-a').value },
        { label: '乙社区原稿', text: $('doc-b').value }
      ]);
    } catch (err) {
      notice($('import-notice'), String(err.message || err), true);
    }
  });

  $('demo-button').addEventListener('click', () => {
    const demo = E.demoManuscripts();
    $('doc-a').value = demo[0].text;
    $('doc-b').value = demo[1].text;
    try { importDocs(demo); }
    catch (err) { notice($('import-notice'), String(err.message || err), true); }
  });

  // ---------------------------------------------------------------- publishing
  $('publish-button').addEventListener('click', () => {
    if (!state.draft) return;
    const prior = E.loadPublished();
    state.draft.version = prior ? (prior.version || 0) + 1 : 1;
    const snapshot = E.savePublished(state.draft);
    state.published = snapshot;
    notice($('publish-notice'),
      '已发布第 ' + snapshot.version + ' 版，共 ' + E.visibleStops(snapshot).length + ' 个可见站。');
    updateStorageNote();
  });

  $('handout-button').addEventListener('click', () => {
    if (!state.draft) return;
    const html = E.handoutHtml(state.draft);
    const version = state.draft.version || 0;
    const entry = E.saveHandout(state.draft, html, '第 ' + version + ' 版');
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'handout-v' + version + '.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice($('publish-notice'),
      '已导出第 ' + version + ' 版讲义（序贯快照 ' + entry.id + '），日后查看仍保持当时的站序。');
    updateStorageNote();
    renderHandoutList();
  });

  function updateStorageNote() {
    const used = E.storageBytes();
    $('storage-note').textContent =
      '本地留存 ' + (used / 1024).toFixed(1) + ' KiB / 上限 4 MiB；仅保留最近两次发布。';
  }

  function renderHandoutList() {
    const list = $('handout-list');
    list.innerHTML = '';
    const handouts = E.listHandouts();
    if (!handouts.length) {
      const li = document.createElement('li');
      li.className = 'order-meta';
      li.textContent = '尚无导出的讲义。';
      list.appendChild(li);
      return;
    }
    handouts.forEach((entry) => {
      const li = document.createElement('li');
      li.className = 'handout-entry';
      const label = document.createElement('span');
      label.className = 'handout-label';
      label.textContent = '第 ' + entry.version + ' 版 · ' +
        new Date(entry.createdAt).toLocaleString('zh-CN') +
        ' · ' + entry.orderUids.length + ' 站';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'secondary';
      open.textContent = '打开';
      open.setAttribute('aria-label', '打开第 ' + entry.version + ' 版讲义');
      open.addEventListener('click', () => openHandout(entry));
      li.appendChild(label);
      li.appendChild(open);
      list.appendChild(li);
    });
  }

  function openHandout(entry) {
    // Serve the archived HTML as-is: the stop order is the snapshot's, not
    // the current draft's. A blob URL opens in a new tab; if a popup blocker
    // intervenes, fall back to downloading the snapshot.
    const blob = new Blob([entry.html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    let opened = null;
    try { opened = window.open(url, '_blank', 'noopener'); } catch (err) { opened = null; }
    if (!opened) {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'handout-v' + entry.version + '-snapshot.html';
      a.click();
      notice($('publish-notice'), '弹窗被拦截，已改为下载第 ' + entry.version + ' 版讲义快照。');
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // ------------------------------------------------------------- initial state
  const published = E.loadPublished();
  if (published) {
    state.draft = E.draftFromPublished(published);
    state.draft.version = published.version;
    renderOrder();
    renderPreview();
    updateStorageNote();
    renderHandoutList();
    notice($('publish-notice'), '已载入已发布第 ' + published.version + ' 版，可继续调序后再发布。');
  } else {
    renderOrder();
    renderPreview();
    updateStorageNote();
    renderHandoutList();
  }
})();
