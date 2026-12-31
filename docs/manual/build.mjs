// 使用說明書排版：content.mjs 的內容 + capture.mjs 的截圖 → HTML → Edge 輸出 PDF。由 make.mjs 呼叫。
// 目錄頁碼分兩輪：第一輪輸出後用 pdf.js 找出每個章節所在的頁碼，第二輪寫回目錄。
import { launch } from './browser.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APPENDIX, CHAPTERS, META } from './content.mjs';

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
let shotsDir = '';
let buildId = '';
const img = f => pathToFileURL(`${shotsDir}/${f}.png`).href;

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Noto+Sans+TC:wght@400;500;700&family=Noto+Serif+TC:wght@600;700;900&display=block');
:root { --ink:#16181c; --muted:#6b6f76; --line:#d9dbde; --gold:#c39a3a; --gold-soft:#e6cf94; --dark:#15171b; --paper:#fff;
  --serif:'Noto Serif TC','PMingLiU',serif; --sans:'Noto Sans TC','Microsoft JhengHei',sans-serif; --mono:'IBM Plex Mono',Consolas,monospace; }
@page { size: A4; margin: 20mm 17mm 18mm 17mm;
  @top-left { content: "活動報到系統 · 使用說明書"; font: 7.5pt var(--sans); color: #8a8e94; vertical-align: bottom; padding-bottom: 4mm; }
  @top-right { content: "內部版 · 不對外提供"; font: 7.5pt var(--sans); color: #8a8e94; vertical-align: bottom; padding-bottom: 4mm; }
  @bottom-left { content: "USER MANUAL · ${META.version} · ${META.date} · 內部使用"; font: 6.5pt var(--mono); letter-spacing: .12em; color: #9a9ea4; vertical-align: top; padding-top: 4mm; }
  @bottom-right { content: counter(page); font: 7.5pt var(--mono); color: #6b6f76; vertical-align: top; padding-top: 4mm; } }
@page bleed { margin: 0; @top-left { content: none } @top-right { content: none } @bottom-left { content: none } @bottom-right { content: none } }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: var(--sans); font-size: 9.6pt; line-height: 1.75; color: var(--ink); }
b { font-weight: 700; }
code { font-family: var(--mono); font-size: .92em; background: #f2f3f4; padding: 0 .3em; border-radius: 2px; }
p { margin: 0 0 2.4mm; }
ul, ol { margin: 0 0 3mm; padding-left: 5.5mm; }
li { margin: .6mm 0; }
.eyebrow { font: 500 7pt var(--mono); letter-spacing: .28em; text-transform: uppercase; color: var(--gold); }

/* 封面與章節頁 */
.bleed { page: bleed; width: 210mm; height: 297mm; position: relative; overflow: hidden; break-after: page; background: var(--dark); color: #e9e9ea;
  background-image: linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px); background-size: 9mm 9mm; }
.cover .logo { position: absolute; left: 20mm; top: 22mm; display: flex; gap: 4mm; align-items: center; }
.cover .logo .mark { width: 11mm; height: 11mm; border-radius: 2mm; background: var(--gold); color: var(--dark); font: 900 16pt var(--serif); display: grid; place-items: center; }
.cover .logo .name { font: 700 11pt var(--serif); color: #f3f3f3; line-height: 1.2; }
.cover .logo .name small { display: block; font: 500 6.5pt var(--mono); letter-spacing: .3em; color: #8d8f94; }
.stamp { position: absolute; right: 20mm; top: 18mm; transform: rotate(-8deg); border: 1.4pt solid var(--gold); color: var(--gold); padding: 2.5mm 6mm; text-align: center; font: 700 13pt var(--serif); letter-spacing: .3em; }
.stamp small { display: block; font: 500 6pt var(--mono); letter-spacing: .25em; }
.cover .main { position: absolute; left: 20mm; right: 20mm; top: 82mm; }
.cover h1 { font: 900 34pt/1.25 var(--serif); margin: 6mm 0 2mm; color: #fff; letter-spacing: .04em; }
.cover h1 + .sub { font: 600 17pt var(--serif); color: #b9bbbf; letter-spacing: .3em; }
.cover .desc { margin-top: 14mm; color: #b9bbbf; font-size: 9.5pt; max-width: 150mm; line-height: 1.9; }
.kpis { position: absolute; left: 20mm; right: 20mm; top: 196mm; display: grid; grid-template-columns: repeat(4, 1fr); border-top: .6pt solid #3a3d43; border-bottom: .6pt solid #3a3d43; }
.kpi { padding: 5mm 0 5mm 4mm; border-left: .6pt solid #3a3d43; }
.kpi:first-child { border-left: 0; padding-left: 0; }
.kpi .k { font: 500 6.5pt var(--mono); color: #8d8f94; letter-spacing: .15em; }
.kpi .v { font: 700 22pt var(--serif); color: var(--gold); line-height: 1.3; }
.kpi .v small { font: 500 8pt var(--sans); color: #b9bbbf; margin-left: 1mm; }
.cover .foot { position: absolute; left: 20mm; right: 20mm; bottom: 18mm; border-top: .6pt solid #3a3d43; padding-top: 4mm; font: 500 7pt var(--mono); letter-spacing: .14em; color: #8d8f94; display: flex; gap: 10mm; }

.divider .bar { position: absolute; left: 0; top: 0; bottom: 0; width: 11mm; background: var(--gold); }
.divider .top { position: absolute; left: 26mm; right: 18mm; top: 18mm; display: flex; justify-content: space-between; font: 500 6.5pt var(--mono); letter-spacing: .3em; color: #8d8f94; }
.divider .top .v { color: var(--gold); }
.divider .num { position: absolute; left: 26mm; top: 52mm; font: 900 88pt/1 var(--serif); color: var(--gold); }
.divider .meta { position: absolute; left: 26mm; right: 26mm; top: 104mm; }
.divider h1 { font: 900 30pt/1.3 var(--serif); color: #fff; margin: 4mm 0 0; letter-spacing: .06em; }
.divider .en { font: italic 600 12pt var(--serif); color: var(--gold-soft); margin-top: 1mm; }
.divider .lead { margin-top: 12mm; color: #c4c6ca; font-size: 10pt; line-height: 1.9; max-width: 140mm; }
.divider table { margin-top: 18mm; width: 140mm; border-collapse: collapse; font-size: 8.5pt; }
.divider td { border-top: .6pt solid #3a3d43; padding: 3mm 0; color: #c4c6ca; vertical-align: top; }
.divider td:first-child { width: 30mm; font: 500 6.5pt var(--mono); letter-spacing: .2em; color: #8d8f94; padding-top: 3.6mm; }

/* 內文頁 */
.page { break-before: page; }
.pagehead { margin-bottom: 5mm; }
.pagehead h1 { font: 900 22pt/1.3 var(--serif); margin: 2mm 0 0; }
h2.sec { margin: 9mm 0 3mm; break-after: avoid; break-inside: avoid; }
h2.sec:first-child { margin-top: 0; }
h2.sec.newpage { break-before: page; margin-top: 0; }
table.keep { break-inside: avoid; }
h2.sec .no { display: block; font: 700 10pt var(--mono); color: var(--gold); letter-spacing: .05em; }
h2.sec .t { font: 900 17pt/1.35 var(--serif); }
h2.sec .en { display: block; font: italic 600 9pt var(--serif); color: var(--muted); margin-top: .5mm; }
.chap-start h2.sec:first-of-type { margin-top: 0; }

table { border-collapse: collapse; width: 100%; margin: 2mm 0 4mm; font-size: 8.8pt; break-inside: auto; }
tr { break-inside: avoid; }
table.grid th { background: var(--ink); color: #fff; font-weight: 500; text-align: left; padding: 2.2mm 3mm; font-size: 8.2pt; letter-spacing: .05em; }
table.grid td { border-bottom: .6pt solid var(--line); padding: 2.2mm 3mm; vertical-align: top; }
table.grid tbody tr:last-child td { border-bottom: .9pt solid #9da1a7; }
table.check td:first-child { font-size: 12pt; color: var(--muted); }
table.kv th { width: 26mm; text-align: left; font-weight: 700; padding: 2.2mm 0; border-bottom: .6pt solid var(--line); vertical-align: top; }
table.kv td { padding: 2.2mm 0; border-bottom: .6pt solid var(--line); }
.sw { display: inline-block; width: 3mm; height: 3mm; border-radius: .6mm; margin-right: 1.5mm; vertical-align: -.3mm; }
.note { color: var(--muted); font-size: 8.6pt; border-left: 1.2pt solid var(--gold); padding-left: 3mm; }
.warn { margin: 3mm 0 4mm; padding: 3mm 4mm; border: .8pt solid #c62828; border-left-width: 3pt; background: #fdf3f3; font-size: 9pt; break-inside: avoid; }

figure { margin: 3mm 0 5mm; break-inside: avoid; text-align: center; }
figure img { display: block; margin: 0 auto; border: .6pt solid #c9ccd0; }
figcaption { font-size: 7.8pt; color: var(--muted); margin-top: 2mm; }
figure.desk img { width: 100%; }
figure.tall img { width: 74%; }
figure.paper img { width: 60%; }
figure.crop-bottom img { width: 100%; height: 92mm; object-fit: cover; object-position: bottom; }
.figrow { display: flex; gap: 4mm; justify-content: center; align-items: flex-start; margin: 3mm 0 5mm; break-inside: avoid; }
.figrow figure { margin: 0; }
.figrow figure.half { width: 49%; } .figrow figure.half img { width: 100%; }
.figrow figure.phone { width: 31%; } .figrow figure.phone img { width: 100%; border-radius: 2mm; }
.figrow figure.phone4 { width: 23.5%; } .figrow figure.phone4 img { width: 100%; border-radius: 2mm; }

.flow { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; margin: 2mm 0 4mm; break-inside: avoid; }
.flow .step { border-top: 2.4pt solid var(--ink); padding-top: 2.5mm; }
.flow .phase { font: 900 11pt var(--serif); }
.flow ol { margin-top: 1.5mm; font-size: 8.8pt; }
dl.faq dt { font-weight: 700; margin-top: 3mm; break-after: avoid; }
dl.faq dt::before { content: "Q　"; color: var(--gold); font-family: var(--mono); }
dl.faq dd { margin: .8mm 0 0; padding-left: 6mm; break-inside: avoid; }

/* 文件資訊 */
.infobar { background: var(--ink); color: var(--gold); font: 500 6.5pt var(--mono); letter-spacing: .3em; padding: 2mm 3mm; margin-top: 4mm; }
.infogrid { display: grid; grid-template-columns: repeat(4, 1fr); border: .6pt solid var(--ink); border-top: 0; }
.infogrid div { padding: 2.5mm 3mm; border-left: .6pt solid var(--line); border-top: .6pt solid var(--line); font-size: 8.6pt; min-height: 12mm; }
.infogrid div:nth-child(4n+1) { border-left: 0; }
.infogrid div:nth-child(-n+4) { border-top: 0; }
.infogrid small { display: block; color: var(--muted); font-size: 6.8pt; }
.subhead { margin-top: 5.5mm; }
.roles { display: grid; grid-template-columns: 30mm 1fr; row-gap: 1.5mm; font-size: 9pt; margin-top: 2mm; }
.roles .r { font-weight: 700; }

/* 目錄 */
.toc-ch { display: flex; justify-content: space-between; align-items: baseline; border-bottom: .9pt solid var(--ink); padding: 2mm 0 1mm; margin-top: 1mm; font: 700 11pt var(--serif); }
.toc-ch .en { font: italic 600 9pt var(--serif); color: var(--muted); margin-left: 3mm; }
.toc-ch .pg { font: 700 10pt var(--mono); }
.toc-secs { display: grid; grid-template-columns: 1fr 1fr; column-gap: 10mm; padding: 1.5mm 0 1mm; }
.toc-s { display: grid; grid-template-columns: 10mm 1fr auto; font-size: 8.8pt; padding: .35mm 0; }
.toc-s .n { font-family: var(--mono); color: var(--muted); font-size: 8pt; }
.toc-s .pg { font-family: var(--mono); font-size: 8pt; }
`;

function figsHtml(figs = []) {
  const out = [];
  let row = [];
  const flush = () => { if (row.length) out.push(`<div class="figrow">${row.join('')}</div>`); row = []; };
  for (const f of figs) {
    const html = `<figure class="${f.cls}"><img src="${img(f.fig)}"><figcaption>${f.caption}</figcaption></figure>`;
    if (['half', 'phone', 'phone4'].includes(f.cls)) row.push(html);
    else { flush(); out.push(html); }
  }
  flush();
  return out.join('');
}

function cover() {
  return `<section class="bleed cover">
<div class="logo"><div class="mark">報</div><div class="name">${META.title}<small>CHECK-IN SYSTEM</small></div></div>
<div class="stamp">內部版<small>INTERNAL · DO NOT SHARE</small></div>
<div class="main">
<div class="eyebrow">User manual · 使用說明書</div>
<h1>${META.title}</h1><div class="sub">${META.subtitle}</div>
<p class="desc">給系統管理員、活動承辦人與報到人員的操作手冊。依角色說明每個畫面怎麼用，並整理活動前的檢查清單、斷網時的處理流程與常見問題。內容依 ${META.date} 的正式版本（${buildId}）實際操作截圖撰寫。</p>
</div>
<div class="kpis">
<div class="kpi"><div class="k">角色</div><div class="v">3<small>種</small></div></div>
<div class="kpi"><div class="k">報到方式</div><div class="v">3<small>種</small></div></div>
<div class="kpi"><div class="k">資料保存</div><div class="v">10<small>天</small></div></div>
<div class="kpi"><div class="k">斷網報到</div><div class="v">離線<small>可用</small></div></div>
</div>
<div class="foot"><span>版次 ${META.version}</span><span>日期 ${META.date}</span><span>狀態 正式版</span><span>${META.url.replace('https://', '')} · 內部使用</span></div>
</section>`;
}

function docInfo() {
  return `<section class="page">
<div class="pagehead"><div class="eyebrow">Document information</div><h1>文件資訊</h1></div>
<div class="infobar">INTERNAL · 內部使用</div>
<div class="infogrid">
<div><small>文件名稱</small>${META.title} 使用說明書</div><div><small>適用對象</small>系統管理員、活動承辦人、報到人員</div><div><small>版次</small>${META.version}</div><div><small>日期</small>${META.date}</div>
<div><small>系統網址</small>${META.url.replace('https://', '')}</div><div><small>適用版本</small>${buildId}</div><div><small>文件類型</small>操作手冊</div><div><small>狀態</small>正式版</div>
</div>
<div class="subhead eyebrow">Revision history · 修訂紀錄</div>
<table class="grid"><thead><tr><th style="width:12%">版次</th><th style="width:18%">日期</th><th>修訂內容</th></tr></thead>
<tbody>${META.revisions.map(r => `<tr><td>${r.version}</td><td>${r.date}</td><td>${r.text}</td></tr>`).join('')}</tbody></table>
<div class="subhead eyebrow">How to read · 閱讀方式</div>
<p>依你的角色閱讀對應章節。第 1 章與第 5 章每個人都適用。</p>
<div class="roles">
<span class="r">系統管理員</span><span>第 1、2、3、5 章。</span>
<span class="r">活動承辦人</span><span>第 1、3、5 章。第 4 章可以印給報到人員。</span>
<span class="r">報到人員</span><span>第 4 章，以及 5.2 斷網處理流程、5.3 常見問題。</span>
<span class="r">春酒摸彩工作人員</span><span>第 6 章。</span>
</div>
<div class="subhead eyebrow">Notice · 說明</div>
<p>畫面截圖使用示範資料，人名與工號都是虛構的。按鈕與欄位名稱以 <b>粗體</b> 表示，網址與帳號以 <code>等寬字</code> 表示。系統更新後畫面可能略有不同，以實際系統為準。</p>
</section>`;
}

function toc(pages) {
  const pg = id => pages[id] ?? '';
  const rows = CHAPTERS.map((c, i) => `
<div class="toc-ch"><span>第 ${i + 1} 章　${c.title}<span class="en">${c.en}</span></span><span class="pg">${pg(`C${c.no}`)}</span></div>
<div class="toc-secs">${c.sections.map(s => `<div class="toc-s"><span class="n">${s.id}</span><span>${s.title}</span><span class="pg">${pg(`S${s.id}`)}</span></div>`).join('')}</div>`).join('');
  return `<section class="page">
<div class="pagehead"><div class="eyebrow">Contents</div><h1>目錄</h1></div>
${rows}
<div class="toc-ch"><span>附錄<span class="en">Appendix</span></span><span class="pg">${pg('SA')}</span></div>
<div class="toc-secs"><div class="toc-s"><span class="n">A</span><span>資料保存與安全</span><span class="pg">${pg('SA')}</span></div></div>
</section>`;
}

function chapter(c, i) {
  const divider = `<section class="bleed divider">
<div class="bar"></div>
<div class="top"><span>USER MANUAL · 使用說明書</span><span class="v">${META.version} · ${META.date}</span></div>
<div class="num">${c.no}</div>
<div class="meta"><div class="eyebrow">Section ${i + 1} · ${c.en}</div><h1>${c.title}</h1><div class="en">${c.en}</div>
<p class="lead">${c.lead}</p>
<table><tr><td>章節</td><td>${c.sections[0].id}–${c.sections.at(-1).id}</td></tr>
<tr><td>內容</td><td>${c.sections.map(s => s.title).join('、')}</td></tr></table></div>
</section>`;
  const body = c.sections.map(s => `
<h2 class="sec${s.newPage ? ' newpage' : ''}"><span class="no">${s.id}</span><span class="t">${s.title}</span><span class="en">${s.en}</span></h2>
${s.html}${figsHtml(s.figs)}${s.after ?? ''}${figsHtml(s.figs2)}`).join('');
  return `${divider}<section class="chap-start">${body}</section>`;
}

function appendix() {
  return `<section class="page"><h2 class="sec"><span class="no">APPENDIX A</span><span class="t">資料保存與安全</span><span class="en">${APPENDIX.en}</span></h2>${APPENDIX.html}</section>`;
}

const html = pages => `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${META.title} 使用說明書</title><style>${CSS}</style></head>
<body>${cover()}${docInfo()}${toc(pages)}${CHAPTERS.map(chapter).join('')}${appendix()}</body></html>`;

/** 用 pdf.js 讀 PDF 每頁的文字 */
async function pdfTexts(browser, buf) {
  const p = await browser.newPage();
  await p.setContent('<html><body></body></html>');
  await p.addScriptTag({ url: `${PDFJS}/pdf.min.js` });
  const texts = await p.evaluate(async ([b64, worker]) => {
    const lib = window.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = worker;
    const doc = await lib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) out.push((await (await doc.getPage(i)).getTextContent()).items.map(t => t.str).join(''));
    return out;
  }, [buf.toString('base64'), `${PDFJS}/pdf.worker.min.js`]);
  await p.close();
  return texts;
}

/** 把 PDF 的某一頁轉成 PNG（紙本簽到表用） */
export async function renderPdfPage(pdf, pageNo, png) {
  const browser = await launch();
  try {
    const p = await browser.newPage();
    await p.setContent('<html><body></body></html>');
    await p.addScriptTag({ url: `${PDFJS}/pdf.min.js` });
    const url = await p.evaluate(async ([b64, n, worker]) => {
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = worker;
      const doc = await lib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise;
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 2.4 });
      const c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      return c.toDataURL('image/png');
    }, [readFileSync(pdf).toString('base64'), pageNo, `${PDFJS}/pdf.worker.min.js`]);
    writeFileSync(png, Buffer.from(url.split(',')[1], 'base64'));
  } finally {
    await browser.close();
  }
}

/** 每個目錄項目在內文中一定會出現、在目錄頁不會出現的文字（去掉空白後比對） */
const norm = s => s.replace(/[\s|]/g, '');
const TARGETS = [
  ...CHAPTERS.map((c, i) => ({ id: `C${c.no}`, text: `SECTION${i + 1}·${c.en}` })),
  ...CHAPTERS.flatMap(c => c.sections.map(s => ({ id: `S${s.id}`, text: `${s.id}${s.title}${s.en}` }))),
  { id: 'SA', text: `APPENDIXA資料保存與安全${APPENDIX.en}` },
].map(t => ({ ...t, text: norm(t.text) }));

export async function build({ shots, out, build: id }) {
  shotsDir = resolve(shots);
  buildId = id;
  const outPdf = resolve(out);
  const htmlPath = resolve(dirname(outPdf), 'manual.html');
  const browser = await launch();
  try {
    const page = await browser.newPage();
    const render = async pages => {
      writeFileSync(htmlPath, html(pages));
      await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      const buf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
      writeFileSync(outPdf, buf);
      return buf;
    };
    const findPages = async buf => {
      const pages = (await pdfTexts(browser, buf)).map(norm);
      const found = { __pages: pages.length };
      for (const t of TARGETS) {
        const i = pages.findIndex(x => x.toUpperCase().includes(t.text.toUpperCase()));
        if (i >= 0) found[t.id] = i + 1;
      }
      return found;
    };
    const first = await findPages(await render({}));
    const second = await findPages(await render(first));
    const missing = TARGETS.filter(t => !second[t.id]).map(t => t.id);
    const moved = TARGETS.filter(t => first[t.id] !== second[t.id]).map(t => t.id);
    console.log(`pages ${second.__pages}, found ${TARGETS.length - missing.length}/${TARGETS.length}, missing: ${missing.join(',') || 'none'}, moved after pass 2: ${moved.join(',') || 'none'}`);
    if (missing.length || moved.length) throw new Error('目錄頁碼沒有對齊，請檢查上面的 missing／moved');
    return second;
  } finally {
    await browser.close();
  }
}
