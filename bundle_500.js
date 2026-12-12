/* 抓前 500 章「乱码正文 + 配套字体」，一次性打包成一个 JSON 下载。
 * 避免浏览器多文件下载拦截。抓完用 decode_bundles.py 解码。
 * 当前页面可以是任意这本小说的章节页或目录页。
 */
(async function () {
  'use strict';
  const END = 500;          // 只抓前 500 章
  const DELAY = 250, RETRY = 3;
  const bm = location.pathname.match(/^\/book\/([^/]+)\/([^/]+)/);
  if (!bm) { console.error('✗ 请在小说页面运行'); return; }
  const bookId = bm[1], slug = bm[2];
  const BASE = `/book/${bookId}/${slug}`;
  const CATALOG = location.origin + BASE + '/catalog';
  const idRe = new RegExp('^' + BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/([A-Za-z0-9]{5,8})$');
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // 提取正文并保留段落换行（DOMParser 文档里 innerText 会退化，需手动处理块级标签）
  function extractText(root) {
    const BLOCK = /^(P|DIV|BR|H[1-6]|LI|ARTICLE|SECTION|BLOCKQUOTE)$/;
    let out = '';
    (function walk(n) {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      const tag = n.nodeName.toUpperCase();
      if (tag === 'BR') { out += '\n'; return; }
      n.childNodes.forEach(walk);
      if (BLOCK.test(tag)) out += '\n';
    })(root);
    return out.replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }


  async function fetchText(url) {
    let last;
    for (let i = 0; i <= RETRY; i++) {
      try {
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.text();
      } catch (e) { last = e; await sleep(700 * (i + 1)); }
    }
    throw last;
  }
  function toB64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }
  const isFont = b => {
    const u = new Uint8Array(b);
    return (u[0] === 0x77 && u[1] === 0x4f && u[2] === 0x46) || (u[0] === 0 && u[1] === 1 && u[2] === 0);
  };
  async function findFont(html) {
    let m = html.match(/[\/A-Za-z0-9_.-]*AntiScraping[\/A-Za-z0-9_.-]*\.woff2/i)
         || html.match(/[\/A-Za-z0-9_.-]+\.woff2/i);
    let fontUrl = m ? new URL(m[0], location.origin).href : '';
    if (!fontUrl) {
      const cm = html.match(/[\/A-Za-z0-9_.-]*AntiScraping[\/A-Za-z0-9_.-]*\.css/i);
      if (cm) {
        try {
          const css = await fetchText(new URL(cm[0], location.origin).href);
          const fm = css.match(/url\(["']?([^"')]+\.woff2[^"')]*)["']?\)/i);
          if (fm) fontUrl = new URL(fm[1], location.origin).href;
        } catch (e) {}
      }
    }
    if (!fontUrl) return null;
    try {
      const r = await fetch(fontUrl, { cache: 'no-store' });
      if (!r.ok) return null;
      const buf = await r.arrayBuffer();
      return isFont(buf) ? { b64: toB64(buf), url: fontUrl } : null;
    } catch (e) { return null; }
  }
  function detectMeta(doc) {
    let book = '', author = '';
    const txt = ((doc.body && (doc.body.innerText || doc.body.textContent)) || '').trim();
    const am = txt.match(/作者\s*[：:]\s*([^\s\n，,。]{1,20})/);
    if (am) author = am[1];
    const bm2 = txt.match(/^\s*([^\n]{1,40})\s*\n\s*作者\s*[：:]/m);
    if (bm2) book = bm2[1].trim();
    if (!book) book = (doc.title || '').split(/\s*[-_|]\s*/)[0].trim();
    return { book: book || slug, author };
  }

  const doc = new DOMParser().parseFromString(await fetchText(CATALOG), 'text/html');
  const meta = detectMeta(doc);
  const chapters = [], seen = new Set();
  doc.querySelectorAll('a[href]').forEach(a => {
    const h = a.getAttribute('href') || '';
    if (!idRe.test(h)) return;
    const id = h.match(idRe)[1];
    if (seen.has(id) || ['catalog','download','index'].includes(id.toLowerCase())) return;
    seen.add(id);
    chapters.push({ title: (a.getAttribute('title') || a.textContent || '').trim(), url: new URL(h, location.origin).href });
  });
  const hi = Math.min(END, chapters.length);
  console.log('=== 抓前 ' + hi + ' 章 ===');
  console.log('书名:', meta.book, '| 作者:', meta.author || '(未识别)', '| 书号:', bookId);

  const bundles = [], failed = [];
  for (let i = 1; i <= hi; i++) {
    const c = chapters[i - 1];
    try {
      const html = await fetchText(c.url);
      const d = new DOMParser().parseFromString(html, 'text/html');
      d.querySelectorAll('script,style,noscript').forEach(e => e.remove());
      const node = d.querySelector('div.reader-content') || d.querySelector('article') || d.body;
      const text = extractText(node);
      const fontB64 = await findFont(html);
      const h1 = d.querySelector('h1');
      const realTitle = (h1 && h1.textContent.trim()) || c.title;
      bundles.push({ no: i, title: realTitle, text: text, font: fontB64 });
      if (!fontB64) console.warn('[' + i + '] 字体未取到');
      if (i % 20 === 0 || i === hi) {
        console.log('[' + i + '/' + hi + '] ' + realTitle + ' | ' + text.length + '字 | 字体' + (fontB64 ? 'OK' : '失败'));
      }
    } catch (e) {
      failed.push(i);
      console.error('[' + i + '] 失败:', e.message);
    }
    await sleep(DELAY);
  }

  const payload = {
    book: meta.book, author: meta.author, slug: slug,
    source: location.origin + BASE, chapters: bundles
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const fname = `bundle_${slug}_1_${bundles.length}.json`;
  a.download = fname;
  document.body.appendChild(a); a.click(); a.remove();
  console.log('>>> 已下载 ' + fname + '（' + bundles.length + '章，约' + Math.round(blob.size / 1048576) + 'MB）');
  console.log('失败章节:', failed.length ? failed.join(',') : '无');
})();
