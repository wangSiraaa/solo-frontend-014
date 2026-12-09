/* XSS-safe HTML cleaner built on inert DOMParser: no network, no script, no
   event handlers. Pasted off-site links lose their href but keep their words. */
(function () {
  'use strict';

  const ALLOWED = new Set([
    'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI',
    'A', 'STRONG', 'EM', 'B', 'I', 'SPAN', 'DIV', 'SECTION', 'ARTICLE',
    'BR', 'CODE', 'PRE', 'BLOCKQUOTE', 'U', 'S'
  ]);

  // Content of these is dropped wholesale, never unwrapped.
  const DROP = new Set([
    'SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED',
    'SVG', 'MATH', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON',
    'META', 'LINK', 'BASE', 'HEAD', 'VIDEO', 'AUDIO', 'CANVAS', 'SOURCE'
  ]);

  // Only in-document fragment references survive as links.
  function safeFragmentHref(raw) {
    const value = String(raw == null ? '' : raw).trim();
    return /^#[\w\-.一-鿿:]+$/.test(value) ? value : '';
  }

  function copyAttributes(from, to) {
    for (const attr of Array.from(from.attributes)) {
      const name = attr.name.toLowerCase();
      if (name === 'href') {
        const href = safeFragmentHref(attr.value);
        if (href) to.setAttribute('href', href);
      } else if (name === 'id' || name === 'title' || name === 'lang' || name === 'dir') {
        to.setAttribute(name, attr.value.slice(0, 400));
      } else if (/^data-[a-z0-9-]+$/.test(name)) {
        to.setAttribute(name, attr.value.slice(0, 500));
      }
      // style/class are dropped: pasted CSS could hide readable text or
      // masquerade as this route's own nav/stop styling. on*, src, action,
      // formaction, target, rel, name ... are dropped too.
    }
  }

  function sanitizeChildren(src, dest, doc) {
    for (let child = src.firstChild; child; child = child.nextSibling) {
      sanitizeNode(child, dest, doc);
    }
  }

  function sanitizeNode(node, dest, doc) {
    if (node.nodeType === 3) { // text
      dest.appendChild(doc.createTextNode(node.nodeValue));
      return;
    }
    if (node.nodeType !== 1) return; // comments / CDATA / PIs are not readable
    const tag = node.tagName;
    if (DROP.has(tag)) return;

    if (tag === 'A') {
      const hasHref = node.hasAttribute('href');
      const href = safeFragmentHref(node.getAttribute('href'));
      if (hasHref && !href) {
        // Off-site citation or unusable link: keep only the original words.
        sanitizeChildren(node, dest, doc);
        return;
      }
      if (!hasHref) {
        // Conditional anchor / stop marker: keep its id, but not as a link.
        const marker = doc.createElement('span');
        copyAttributes(node, marker);
        dest.appendChild(marker);
        sanitizeChildren(node, marker, doc);
        return;
      }
    }

    if (!ALLOWED.has(tag)) {
      // Unknown wrappers keep their readable text but lose their behaviour.
      // Preserve an id/data marker so station anchors remain addressable.
      const keepId = node.getAttribute('id') || node.getAttribute('data-marker');
      if (keepId) {
        const span = doc.createElement('span');
        copyAttributes(node, span);
        dest.appendChild(span);
        sanitizeChildren(node, span, doc);
      } else {
        sanitizeChildren(node, dest, doc);
      }
      return;
    }

    const el = doc.createElement(tag);
    copyAttributes(node, el);
    dest.appendChild(el);
    sanitizeChildren(node, el, doc);
  }

  function parse(source) {
    if (typeof source !== 'string') return document.createDocumentFragment();
    // text/html via DOMParser is inert: it never fetches resources or runs JS.
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const frag = document.createDocumentFragment();
    sanitizeChildren(doc.body, frag, document);
    return frag;
  }

  window.SafeHtml = { parse };
})();
