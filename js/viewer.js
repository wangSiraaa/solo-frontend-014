(function () {
  'use strict';
  const view = document.getElementById('view');
  const route = RouteEngine.loadPublished();
  if (!route) {
    view.innerHTML = '<div class="banner"><p class="banner-title">暂无已发布的路线</p>' +
      '<p>编辑尚未发布路线。请先在编排台导入两份稿件并发布。</p>' +
      '<p><a href="editor.html">前往编排台</a></p></div>';
    return;
  }
  view.innerHTML =
    '<div class="viewer-layout">' +
    // Outline comes first in DOM so the keyboard/screen-reader path reaches the
    // station directory before the long body; CSS places it on the right.
    '<aside class="viewer-side">' +
    '<p class="viewer-kicker">第 ' + Number(route.version || 1) + ' 版</p>' +
    RouteEngine.outlineHtml(route) +
    '<p class="viewer-note">方向键在目录中移动，回车即可到达该站标题；<br>随后用 Tab 即可继续读到下一站。</p>' +
    '</aside>' +
    '<main id="route-main" class="route-paper" tabindex="-1">' +
    RouteEngine.routeCoreHtml(route) +
    '<p class="print-hint"><button type="button" class="print-button">打印讲义</button> ' +
    '<span>打印内容与本页站点顺序一致</span></p>' +
    '</main>' +
    '</div>';

  RouteEngine.attachStopNavigation(view);
  RouteEngine.focusFromHash(view);
  const printBtn = view.querySelector('.print-button');
  if (printBtn) printBtn.addEventListener('click', () => window.print());
})();
