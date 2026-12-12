/* ============ 通用全本抓取脚本（自动翻页目录）============
 * 用法：打开任意一本小说的【目录页】(网址以 /catalog 结尾)，F12 控制台粘贴运行。
 * 脚本会读取页面底部的分页控件(.pagination)，自动遍历 /catalog/2、/catalog/3...
 * 收集全部分页的章节URL，然后逐章抓「乱码正文 + 配套字体」，每 BATCH 章打包下载。
 * 抓完用 decode_bundles.py 解码成可读 TXT。
 *
 * 可选配置：
 *   START / END  : 章节范围（断点续抓改 START；想先测试改 END=10）
 *   BATCH        : 每个数据包章数
 *   BOOK_NAME/AUTHOR : 识别错了才手动填
 */
(async function () {
  'use strict';
  /* ---------- 可选配置 ---------- */
  const START = 1, END = 99999;
  const BATCH = 100;
  const DELAY = 250, RETRY = 3;
  const BOOK_NAME = '', AUTHOR = '';
  /* ---------------------------------------- */

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const bm = location.pathname.match(/^\/book\/([^/]+)\/([^/]+)/);
  if (!bm) { console.error('✗ 请在小说页面运行（网址形如 /book/书号/书名/catalog）'); return; }
  const bookId = bm[1], slug = bm[2];
  const BASE = `/book/${bookId}/${slug}`;
  const CATALOG = location.origin + BASE + '/catalog';
  const idRe = new RegExp(BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/([A-Za-z0-9]{5,8})$');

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
  function detectMeta(doc) {
    let book = BOOK_NAME.trim(), author = AUTHOR.trim();
    const txt = ((doc.body && (doc.body.innerText || doc.body.textContent)) || '').trim();
    const am = txt.match(/作者\s*[：:]\s*([^\s\n，,。]{1,20})/);
    if (am && !author) author = am[1];
    if (!book) {
      const bm2 = txt.match(/^\s*([^\n]{1,40})\s*\n\s*作者\s*[：:]/m);
      if (bm2) book = bm2[1].trim();
    }
    if (!book) book = (doc.title || '').split(/\s*[-_|]\s*/)[0].trim();
    if (!book || /^(目录|章节|开始阅读)$/.test(book)) {
      const h1 = doc.querySelector('h1');
      if (h1) book = (h1.textContent || '').trim();
    }
    return { book: book || slug, author };
  }
  function save(meta, bundles, from, to) {
    const payload = { book: meta.book, author: meta.author, slug: slug, source: location.origin + BASE, chapters: bundles };
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bundle_${slug}_${from}_${to}.json`;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // 收集某页 HTML 里的章节链接（去重，返回本页首末章标题用于验证分页）
  function collectFromHtml(html, list, seen) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let cnt = 0, first = '', last = '';
    doc.querySelectorAll('a[href]').forEach(a => {
      const h = a.getAttribute('href') || '';
      const m = h.match(idRe);
      if (!m) return;
      const id = m[1];
      if (seen.has(id) || ['catalog', 'download', 'index'].includes(id.toLowerCase())) return;
      seen.add(id);
      const title = (a.getAttribute('title') || a.textContent || '').trim();
      list.push({ id, title, url: new URL(h, location.origin).href });
      if (!first) first = title;
      last = title;
      cnt++;
    });
    return { cnt, first, last, doc };
  }

  /* ---------- 1) 读取分页控件（仅作为参考，不硬依赖） ---------- */
  console.log('=== 通用全本抓取（自动翻页）===');
  let firstHtml;
  if (/\/catalog\/?$/.test(location.pathname)) {
    firstHtml = document.documentElement.outerHTML;
  } else {
    firstHtml = await fetchText(CATALOG);
  }
  const pdoc = new DOMParser().parseFromString(firstHtml, 'text/html');
  const pageSet = new Set();
  pdoc.querySelectorAll('.pagination a[href], .pagination li a, nav a[href]').forEach(a => {
    const h = a.getAttribute('href') || '';
    const m = h.match(/\/catalog\/(\d+)\/?(?:\?|$)/);
    if (m) pageSet.add(Number(m[1]));
    const t = (a.textContent || '').trim();
    if (/^\d{1,4}$/.test(t)) pageSet.add(Number(t));
  });
  (firstHtml.match(new RegExp(BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/catalog/(\\d+)', 'g')) || []).forEach(u => {
    const m = u.match(/catalog\/(\d+)/); if (m) pageSet.add(Number(m[1]));
  });
  const hintPages = pageSet.size ? Math.max(...pageSet) : 0;
  console.log('书号:', bookId, '| 分页控件提示:', hintPages ? hintPages + '页' : '未读到');

  /* ---------- 2) 逐页试探收集章节URL，直到某页无新章 ---------- */
  const chapters = [], seen = new Set();
  const perPage = [];
  let meta = null;
  const HARD_CAP = Math.max(50, hintPages + 5);  // 安全上限，防止意外死循环
  for (let p = 1; p <= HARD_CAP; p++) {
    const url = p === 1 ? CATALOG : location.origin + BASE + '/catalog/' + p;
    let html;
    try { html = (p === 1 && firstHtml) ? firstHtml : await fetchText(url); }
    catch (e) {
      if (p > 1) { console.log('  第' + p + '页无更多内容，翻页结束'); break; }
      console.warn('  第1页抓取失败:', e.message); continue;
    }
    const r = collectFromHtml(html, chapters, seen);
    if (p === 1) meta = detectMeta(r.doc);
    perPage.push('  第' + p + '页: ' + r.cnt + '章 (' + (r.first || '?') + ' ... ' + (r.last || '?') + ')');
    // 某页一个去重后的新章都没有 → 到底了（第2页起才判断，避免第1页误判）
    if (p > 1 && r.cnt === 0) {
      perPage.pop();
      console.log('  第' + p + '页无新章节，翻页结束');
      break;
    }
    await sleep(200);
  }
  if (!meta) meta = detectMeta(pdoc);

  console.log('========== 目录汇总 ==========');
  console.log('书名:', meta.book, '| 作者:', meta.author || '(未识别)', '| 书号:', bookId);
  console.log('提示: 书名/作者识别不对？改脚本顶部 BOOK_NAME / AUTHOR 后重跑');
  perPage.forEach(x => console.log(x));
  console.log('合计收集章节URL:', chapters.length, '章（已按ID去重）');
  console.log('本次抓', START, '-', Math.min(END, chapters.length));
  console.log('================================');

  /* ---------- 3) 逐章抓正文 + 字体 ---------- */
  const lo = Math.max(1, START), hi = Math.min(END, chapters.length);
  if (hi < lo) { console.error('没有可抓的章节'); return; }
  let batch = [], failed = [];
  for (let i = lo; i <= hi; i++) {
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
      batch.push({ no: i, title: realTitle, text, font: fontB64 });
      if (!fontB64) console.warn('[' + i + '] 字体未取到，该章将无法解码');
      if (i % 20 === 0 || i === hi) {
        console.log('[' + i + '/' + hi + '] ' + realTitle + ' | ' + text.length + '字 | 字体' + (fontB64 ? 'OK' : '失败'));
      }
    } catch (e) {
      failed.push(i);
      console.error('[' + i + '] 失败:', c.title, e.message);
    }
    await sleep(DELAY);
    if (batch.length >= BATCH || i === hi) {
      save(meta, batch, batch[0].no, batch[batch.length - 1].no);
      console.log('>>> 已下载 bundle_' + slug + '_' + batch[0].no + '_' + batch[batch.length - 1].no + '.json（' + batch.length + '章，约' + Math.round(new Blob([JSON.stringify(batch)]).size / 1048576) + 'MB）');
      batch = [];
      await sleep(600);
    }
  }
  console.log('==== 抓取完成。失败章节:', failed.length ? failed.join(',') : '无');
  console.log('把下载的 bundle_*.json 发我解码即可。');
})();
