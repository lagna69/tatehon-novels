'use strict';

/* ============================================================
   小説PDFメーカー
   - 静的サイト（GitHub Pagesでそのまま公開可能）
   - 本文を自前でページ分割してプレビューし、印刷CSSでPDF化する
   ============================================================ */

const $ = (id) => document.getElementById(id);
const PT_TO_MM = 25.4 / 72;
const MM_TO_PX = 96 / 25.4;
const STORAGE_KEY = 'novelPdfMaker.v1';

const PAGE_SIZES = {
  A6: [105, 148], B6: [128, 182], A5: [148, 210], B5: [182, 257],
  A4: [210, 297], A5S: [148, 148], B5S: [182, 182],
};

const SAMPLE_TEXT = `　星屑の図書室

　雨上がりの夕方、駅前の古い図書室は、濡れた石畳の匂いと、紙の匂いとが混ざった静けさに包まれていた。
「いらっしゃい。今日は少し早いのね」
　カウンターの向こうで、司書の澪が顔を上げた。彼女の指先には、返却されたばかりの本が三冊、きちんと重ねられている。
「仕事が早く終わったんです。それに、昨日の続きが気になって」
「あら、嬉しい。あの物語、ちょうど山場だったものね」
　澪は微笑んで、棚の奥から一冊の本を取り出した。背表紙の金文字は、夕日の残り火を受けてほのかに光っている。

　窓の外では、雲の切れ間から細い光が差し込んでいた。机に並んだ椅子はどれも空いていて、聞こえるのは壁時計の針の音と、ページをめくる小さな音だけだった。
　彼は本を開いた。昨日の最後に読んだ一文が、すぐに目に飛び込んでくる。主人公は扉の前で立ち止まり、鍵を握りしめていた。開けるべきか、開けざるべきか。
「ねえ」
　不意に澪が声をかけた。
「その本、最後まで読んだら感想を聞かせて。私、あの結末が大好きなの」
「分かりました。じゃあ、今日中に読み終えます」
「無理はしないで。物語は、急いで読むものじゃないから」
　そう言って彼女は、湯気の立つ紅茶をそっと机の端に置いた。カップの縁で、夕日の光が小さく揺れている。

　彼は頷いて、再びページへ目を落とした。扉の向こうには何があるのか。鍵が回る音が、静かな図書室に響くような気がした。
　――この続きは、あなたの物語です。
　本文欄に自分の原稿を貼り付けて、左の設定を動かしてみてください。行数・行間・文字サイズ・余白を変えると、プレビューがその場で組み直されます。
　段落がページをまたいでしまうときは、プレビューの行をクリックしてください。段落の前に空行を入れて、次のページへ押し出すことができます。`;

const DEFAULT_STATE = {
  pageSize: 'A5', customW: 148, customH: 210, landscape: false,
  writing: 'vertical', startSide: 'right',
  fontFamily: "'Shippori Mincho','Noto Serif JP',serif",
  fontSize: 10, letterSpacing: 0,
  lockMode: 'lines', linesPerPage: 15, lineHeight: 1.8,
  columns: 1, columnGap: 8,
  marginTop: 18, marginBottom: 18, marginInner: 18, marginOuter: 15,
  indent: false, avoidWidow: false,
  showPageNum: true, startPageNum: 1, pageNumFormat: 'plain', pageNumPos: 'bottom-outer',
  showTitle: false, titleRight: '星屑の図書室', titleLeft: '', titlePos: 'top-outer',
  headerSize: 8, hideFirstHeader: true,
  previewMode: 'spread', zoom: 100, zoomAuto: true, syncCursor: true,
  coverEnabled: false, coverImage: '', coverName: '', coverW: 0, coverH: 0,
  coverMode: 'crop', coverBg: '#f7f1e3', coverCountNumbering: false,
  coverOverlay: false, coverTitle: '', coverAuthor: '',
  coverTitlePos: 'top-center', coverTitleSize: 28, coverTitleColor: '#2b2620',
};

let state = { ...DEFAULT_STATE };
let images = [];           // {id, name, dataUrl, mode: 'inline'|'page'|'page-inset', span}
let undoStack = [];
let currentLineMap = [];   // プレビューの行ID -> 行情報
let selectedLine = null;
let saveWarned = false;

/* ---------------- ユーティリティ ---------------- */
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const num = (v, fallback) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}
function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------------- 組版計算 ---------------- */
function pageDimensions() {
  let [w, h] = state.pageSize === 'custom'
    ? [num(state.customW, 148), num(state.customH, 210)]
    : PAGE_SIZES[state.pageSize] || PAGE_SIZES.A5;
  if (state.landscape) [w, h] = [h, w];
  return { pw: w, ph: h };
}

function computeMetrics() {
  const { pw, ph } = pageDimensions();
  const vertical = state.writing === 'vertical';
  const contentW = Math.max(10, pw - state.marginInner - state.marginOuter);
  const contentH = Math.max(10, ph - state.marginTop - state.marginBottom);
  const cross = vertical ? contentW : contentH;   // 行が並ぶ方向
  const length = vertical ? contentH : contentW;  // 1行の長さ方向
  const fontMm = state.fontSize * PT_TO_MM;

  let lines, pitch;
  if (state.lockMode === 'lines') {
    lines = clamp(Math.round(state.linesPerPage), 1, 80);
    pitch = cross / lines;
  } else {
    pitch = fontMm * state.lineHeight;
    lines = clamp(Math.floor(cross / pitch), 1, 80);
  }
  const lineHeight = pitch / fontMm;
  const cols = clamp(Math.round(state.columns), 1, 3);
  const colLen = Math.max(10, (length - state.columnGap * (cols - 1)) / cols);
  const charAdvance = fontMm * (1 + state.letterSpacing);
  const charsPerLine = clamp(Math.floor(colLen / charAdvance), 1, 200);
  return {
    pw, ph, vertical, contentW, contentH, cross, length, fontMm,
    lines, pitch, lineHeight, cols, colLen, charsPerLine,
  };
}

/* ---------------- 行分割（禁則処理つき） ---------------- */
const NO_START = '、。・：；？！ゝゞーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ)）]］}｝」』】〉》”’.,:;?!)';
const NO_END = '(（[［{｛「『【〈《“‘';
const charUnits = (ch) => (/[\x20-\x7E]/.test(ch) || /[\uFF61-\uFF9F]/.test(ch) ? 0.5 : 1);

function wrapParagraph(text, capacity, paraOffset) {
  let display = text;
  let shift = 0;
  if (state.indent && text && !/^[　\s「『（【]/.test(text)) {
    display = '　' + text;
    shift = 1;
  }
  const lines = [];
  let i = 0;
  while (i < display.length) {
    let j = i;
    let units = 0;
    while (j < display.length) {
      const u = charUnits(display[j]);
      if (units + u > capacity && j > i) break;
      units += u;
      j += 1;
    }
    if (j < display.length) {
      // 行頭禁則：句読点・閉じ括弧などは前の行にぶら下げる
      while (j < display.length && NO_START.includes(display[j])) j += 1;
      // 英数字の単語の途中ではなるべく割らない
      if (/[A-Za-z0-9]/.test(display[j - 1] || '') && /[A-Za-z0-9]/.test(display[j] || '')) {
        let k = j;
        while (k > i && /[A-Za-z0-9]/.test(display[k - 1])) k -= 1;
        if (k > i && j - k <= capacity / 2) j = k;
      }
      // 行末禁則：開き括弧が行末に残らないよう次の行へ送る
      if (j - i > 1 && NO_END.includes(display[j - 1])) j -= 1;
    }
    lines.push({
      kind: 'line',
      text: display.slice(i, j),
      offset: paraOffset + Math.max(0, i - shift),
      paraOffset,
      isFirst: i === 0,
    });
    i = j;
  }
  if (!lines.length) lines.push({ kind: 'line', text: '', offset: paraOffset, paraOffset, isFirst: true });
  return lines;
}

/* ---------------- ページ分割 ---------------- */
function paginate(source, m) {
  const pages = [];
  const newPage = (kind = 'text', image = null) => ({
    kind, image,
    columns: Array.from({ length: m.cols }, () => []),
  });
  let page = newPage();
  let col = 0;
  let used = 0;
  const pageHasContent = () => page.columns.some((c) => c.length > 0);
  const startFreshPage = () => { page = newPage(); col = 0; used = 0; };
  const nextColumnOrPage = () => {
    if (col < m.cols - 1) { col += 1; used = 0; }
    else { pages.push(page); startFreshPage(); }
  };
  const addItem = (item, span) => {
    const s = clamp(span, 1, m.lines);
    if (used + s > m.lines) nextColumnOrPage();
    page.columns[col].push(item);
    used += s;
  };

  const rawLines = source.split('\n');
  // 末尾の改行は「最後の空行」ではなく終端として扱う
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();

  let offset = 0;
  for (const raw of rawLines) {
    const lineOffset = offset;
    offset += raw.length + 1;
    const trimmed = raw.trim();

    if (trimmed === '[[改ページ]]') {
      pages.push(page);
      startFreshPage();
      continue;
    }
    if (trimmed === '[[空白ページ]]') {
      if (pageHasContent()) pages.push(page);
      pages.push(newPage('blank'));
      startFreshPage();
      continue;
    }
    if (trimmed === '[[改段]]') {
      nextColumnOrPage();
      continue;
    }
    const imgMatch = trimmed.match(/^\[\[挿絵:(.+)\]\]$/);
    if (imgMatch) {
      const name = imgMatch[1].trim();
      const img = images.find((im) => im.name === name) || null;
      if (img && (img.mode === 'page' || img.mode === 'page-inset')) {
        if (pageHasContent()) pages.push(page);
        pages.push(newPage(img.mode, img));
        startFreshPage();
      } else {
        addItem(
          { kind: 'image', image: img, name, offset: lineOffset, paraOffset: lineOffset, text: trimmed },
          img ? img.span : 6,
        );
      }
      continue;
    }
    if (raw === '') {
      addItem({ kind: 'blank', text: '', offset: lineOffset, paraOffset: lineOffset }, 1);
      continue;
    }
    const wrapped = wrapParagraph(raw, m.charsPerLine, lineOffset);
    // 段落の泣き別れ回避（任意）：最後の1行だけに段落の頭が来たら空行で送る
    if (state.avoidWidow && wrapped.length > 1 && used === m.lines - 1 && used > 0) {
      addItem({ kind: 'blank', text: '', offset: lineOffset, paraOffset: lineOffset, filler: true }, 1);
    }
    for (const line of wrapped) addItem(line, 1);
  }
  if (pageHasContent() || pages.length === 0) pages.push(page);
  return pages;
}

function buildPages(source, m) {
  const body = paginate(source, m);
  if (!state.coverEnabled) return body;
  return [{ kind: 'cover', image: null, columns: [] }, ...body];
}
const coverOffset = () => (state.coverEnabled ? 1 : 0);

/* ---------------- 描画 ---------------- */
function renderLineText(text, vertical) {
  if (!vertical) return escapeHtml(text);
  // 1〜2桁の数字は縦中横にする
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (/[0-9]/.test(text[i])) {
      let j = i;
      while (j < text.length && /[0-9]/.test(text[j])) j += 1;
      const run = text.slice(i, j);
      out += run.length <= 2 ? `<span class="tcy">${run}</span>` : escapeHtml(run);
      i = j;
    } else {
      out += escapeHtml(text[i]);
      i += 1;
    }
  }
  return out;
}

function resolveHfPosition(pos, side) {
  const [v, h] = pos.split('-');
  let horiz = h;
  if (h === 'outer') horiz = side === 'right' ? 'right' : 'left';
  if (h === 'inner') horiz = side === 'right' ? 'left' : 'right';
  return `pos-${v} pos-${horiz}`;
}

function pageSide(index) {
  if (state.startSide === 'right') return index % 2 === 0 ? 'right' : 'left';
  return index % 2 === 0 ? 'left' : 'right';
}

function renderPage(page, index, m, zoom, total = 0, forPrint = false) {
  const isCover = page.kind === 'cover';
  const bodyIndex = index - coverOffset();
  const side = isCover ? state.startSide : pageSide(bodyIndex);
  const ml = side === 'right' ? state.marginInner : state.marginOuter;
  const mr = side === 'right' ? state.marginOuter : state.marginInner;
  const vars = [
    `--pw:${m.pw}`, `--ph:${m.ph}`, `--zoom:${zoom}`,
    `--mt:${state.marginTop}`, `--mb:${state.marginBottom}`,
    `--ml:${ml}`, `--mr:${mr}`,
    `--pitch:${m.pitch}`, `--col-len:${m.colLen}`,
    `--col-gap:${state.columnGap}`,
    `--fs:${state.fontSize}`, `--ls:${state.letterSpacing}`,
    `--hf-size:${state.headerSize}`,
    `--body-font:${state.fontFamily}`,
  ].join(';');

  let inner = '';
  if (isCover) {
    const img = state.coverImage
      ? `<img src="${state.coverImage}" alt="${escapeHtml(state.coverName || '表紙')}">`
      : '<div class="cover-empty">表紙画像が未設定です<br>左の「表紙」から画像を選んでください</div>';
    let overlay = '';
    if (state.coverOverlay && (state.coverTitle || state.coverAuthor)) {
      overlay = `<div class="cover-overlay pos-${state.coverTitlePos}" style="--cover-color:${escapeHtml(state.coverTitleColor)};--cover-title-size:${state.coverTitleSize}">`
        + (state.coverTitle ? `<div class="cover-title">${escapeHtml(state.coverTitle)}</div>` : '')
        + (state.coverAuthor ? `<div class="cover-author">${escapeHtml(state.coverAuthor)}</div>` : '')
        + '</div>';
    }
    inner = `<div class="cover-page mode-${state.coverMode}" style="--cover-bg:${escapeHtml(state.coverBg)}">${img}${overlay}</div>`;
  } else if (page.kind === 'page' || page.kind === 'page-inset') {
    const inset = page.kind === 'page-inset' ? ' inset' : '';
    inner = `<div class="page-image${inset}"><img src="${page.image.dataUrl}" alt="${escapeHtml(page.image.name)}"></div>`;
  } else if (page.kind === 'text') {
    const colsHtml = page.columns.map((items) => {
      const itemsHtml = items.map((item) => {
        const lineId = forPrint ? -1 : currentLineMap.length;
        if (!forPrint) currentLineMap.push({ ...item, pageIndex: bodyIndex });
        const idAttr = forPrint ? '' : ` data-line-id="${lineId}"`;
        if (item.kind === 'image') {
          const span = item.image ? clamp(item.image.span, 1, m.lines) : 6;
          const body = item.image
            ? `<img src="${item.image.dataUrl}" alt="${escapeHtml(item.name)}">`
            : `<div class="missing-image">挿絵「${escapeHtml(item.name)}」<br>画像が未登録です。左の「挿絵画像」から同じ名前で追加してください。</div>`;
          return `<div class="inline-image"${idAttr} style="--span:${span}" title="クリックで操作">${body}</div>`;
        }
        const cls = item.kind === 'blank' ? 'line blank' : 'line';
        return `<div class="${cls}"${idAttr} title="クリックでこの段落を次ページへ押し出せます">${renderLineText(item.text, m.vertical)}</div>`;
      }).join('');
      return `<div class="column">${itemsHtml}</div>`;
    }).join('');
    inner = `<div class="page-content">${colsHtml}</div>`;
  }

  // ページ番号・タイトル
  let hf = '';
  const hideHf = isCover || (state.hideFirstHeader && bodyIndex === 0);
  if (!hideHf && state.showPageNum) {
    const n = state.startPageNum + bodyIndex + (state.coverEnabled && state.coverCountNumbering ? 1 : 0);
    const label = state.pageNumFormat === 'dash' ? `- ${n} -`
      : state.pageNumFormat === 'paren' ? `（${n}）` : `${n}`;
    hf += `<div class="hf ${resolveHfPosition(state.pageNumPos, side)}">${escapeHtml(label)}</div>`;
  }
  if (!hideHf && state.showTitle) {
    const title = side === 'right'
      ? (state.titleRight || state.titleLeft)
      : (state.titleLeft || state.titleRight);
    if (title) hf += `<div class="hf ${resolveHfPosition(state.titlePos, side)}">${escapeHtml(title)}</div>`;
  }

  return `<div class="page ${m.vertical ? 'vertical' : 'horizontal'} ${side}${index === total - 1 ? ' last' : ''}" data-page-index="${index}" style="${vars}">${inner}${hf}</div>`;
}

// PDF用は見開きの表示順（右始まりでは 2,1,4,3…）ではなく、必ず正順で並べる
function printHtml(pages, m, zoom) {
  return pages.map((p, i) => renderPage(p, i, m, zoom, pages.length, true)).join('');
}

function currentZoom(m) {
  if (!state.zoomAuto) return clamp(state.zoom, 10, 300) / 100;
  const wrap = $('preview');
  const avail = Math.max(280, wrap.clientWidth - 40);
  const pagesAcross = state.previewMode === 'spread' ? 2 : 1;
  const widthPx = m.pw * MM_TO_PX * pagesAcross;
  return clamp(avail / widthPx, 0.18, 1.15);
}

function render(keepScroll = true) {
  const source = $('source').value;
  const m = computeMetrics();
  const pages = buildPages(source, m);
  const zoom = currentZoom(m);
  currentLineMap = [];
  selectedLine = null;
  hidePopover();

  const preview = $('preview');
  const scrollTop = preview.scrollTop;
  const scrollLeft = preview.scrollLeft;

  let html = '';
  if (state.previewMode === 'spread') {
    const spacerHtml = `<div class="spread-spacer" style="flex:none;width:${m.pw * MM_TO_PX * zoom}px"></div>`;
    let start = 0;
    if (state.coverEnabled && pages.length) {
      // 表紙は見開きにせず1枚で見せる
      const cover = renderPage(pages[0], 0, m, zoom, pages.length);
      html += state.startSide === 'right'
        ? `<div class="spread">${spacerHtml}${cover}</div>`
        : `<div class="spread">${cover}${spacerHtml}</div>`;
      start = 1;
    }
    for (let i = start; i < pages.length; i += 2) {
      const first = renderPage(pages[i], i, m, zoom, pages.length);
      const second = i + 1 < pages.length ? renderPage(pages[i + 1], i + 1, m, zoom, pages.length) : null;
      const spacer = `<div class="spread-spacer" style="flex:none;width:${m.pw * MM_TO_PX * zoom}px"></div>`;
      if (state.startSide === 'right') {
        // 右始まり：右に奇数ページ、左に偶数ページ
        html += `<div class="spread">${second || spacer}${first}</div>`;
      } else {
        html += `<div class="spread">${first}${second || spacer}</div>`;
      }
    }
  } else {
    html = pages.map((p, i) => `<div class="spread single">${renderPage(p, i, m, zoom, pages.length)}</div>`).join('');
  }
  preview.innerHTML = html;
  $('print-area').innerHTML = printHtml(pages, m, zoom);
  if (keepScroll) { preview.scrollTop = scrollTop; preview.scrollLeft = scrollLeft; }

  $('page-size-style').textContent = `@page{size:${m.pw}mm ${m.ph}mm;margin:0}`;

  // 情報表示と連動コントロールの同期
  $('page-count').textContent = state.coverEnabled
    ? `全 ${pages.length} ページ（表紙＋本文 ${pages.length - 1} ページ）`
    : `全 ${pages.length} ページ`;
  const charCount = source.replace(/\[\[(改ページ|空白ページ|改段|挿絵:[^\]]+)\]\]/g, '').replace(/\s/g, '').length;
  $('char-count').textContent = `${charCount.toLocaleString()}字（400字詰め約${Math.max(1, Math.ceil(charCount / 400))}枚）`;
  $('derived-info').innerHTML =
    `1行 <b>約${m.charsPerLine}字</b> × 1段 <b>${m.lines}行</b> × <b>${m.cols}段</b>` +
    `（1ページ最大 約${(m.charsPerLine * m.lines * m.cols).toLocaleString()}字）<br>` +
    `行間 実効 <b>${m.lineHeight.toFixed(2)}</b>（行送り ${m.pitch.toFixed(2)}mm）／ 拡大率 ${Math.round(zoom * 100)}%`;
  $('pitch-warn').hidden = m.lineHeight >= 1.25;

  syncPair('lines', m.lines);
  syncPair('line-height', Math.round(m.lineHeight * 100) / 100);
  $('lines-out').textContent = `${m.lines} 行`;
  $('line-height-out').textContent = m.lineHeight.toFixed(2);
  $('zoom-out').textContent = state.zoomAuto ? `自動（${Math.round(zoom * 100)}%）` : `${state.zoom}%`;
}

function syncPair(base, value) {
  const range = $(base === 'lines' ? 'lines-per-page' : base);
  const number = $(`${base}-num`);
  if (range) range.value = clamp(value, num(range.min, 0), num(range.max, 999));
  if (number && document.activeElement !== number) number.value = value;
}

/* ---------------- 設定UIとの同期 ---------------- */
const SLIDERS = [
  ['font-size', 'fontSize', (v) => `${v} pt`],
  ['letter-spacing', 'letterSpacing', (v) => `${v} em`],
  ['column-gap', 'columnGap', (v) => `${v} mm`],
  ['margin-top', 'marginTop', (v) => `${v} mm`],
  ['margin-bottom', 'marginBottom', (v) => `${v} mm`],
  ['margin-inner', 'marginInner', (v) => `${v} mm`],
  ['margin-outer', 'marginOuter', (v) => `${v} mm`],
  ['header-size', 'headerSize', (v) => `${v} pt`],
  ['zoom', 'zoom', (v) => `${v}%`],
  ['cover-title-size', 'coverTitleSize', (v) => `${v} pt`],
];

function applyStateToUI() {
  $('page-size').value = state.pageSize;
  $('custom-size').hidden = state.pageSize !== 'custom';
  $('custom-w').value = state.customW;
  $('custom-h').value = state.customH;
  $('landscape').checked = state.landscape;
  document.querySelector(`input[name="writing"][value="${state.writing}"]`).checked = true;
  document.querySelector(`input[name="start-side"][value="${state.startSide}"]`).checked = true;
  $('font-family').value = state.fontFamily;
  document.querySelector(`input[name="lock-mode"][value="${state.lockMode}"]`).checked = true;
  $('columns').value = String(state.columns);
  $('indent').checked = state.indent;
  $('avoid-widow').checked = state.avoidWidow;
  $('show-page-num').checked = state.showPageNum;
  $('start-page-num').value = state.startPageNum;
  $('page-num-format').value = state.pageNumFormat;
  $('page-num-pos').value = state.pageNumPos;
  $('show-title').checked = state.showTitle;
  $('title-right').value = state.titleRight;
  $('title-left').value = state.titleLeft;
  $('title-pos').value = state.titlePos;
  $('hide-first-header').checked = state.hideFirstHeader;
  document.querySelector(`input[name="preview-mode"][value="${state.previewMode}"]`).checked = true;
  $('zoom-auto').checked = state.zoomAuto;
  $('sync-cursor').checked = state.syncCursor;
  $('cover-enabled').checked = state.coverEnabled;
  $('cover-mode').value = state.coverMode;
  $('cover-bg').value = state.coverBg;
  $('cover-bg-text').value = state.coverBg;
  $('cover-count-numbering').checked = state.coverCountNumbering;
  $('cover-overlay').checked = state.coverOverlay;
  $('cover-overlay-fields').hidden = !state.coverOverlay;
  $('cover-title').value = state.coverTitle;
  $('cover-author').value = state.coverAuthor;
  $('cover-title-pos').value = state.coverTitlePos;
  $('cover-title-color').value = state.coverTitleColor;
  $('cover-title-color-text').value = state.coverTitleColor;
  updateCoverThumb();
  for (const [id, key, fmt] of SLIDERS) {
    $(id).value = state[key];
    $(`${id}-num`).value = state[key];
    const out = $(`${id}-out`);
    if (out) out.textContent = fmt(state[key]);
  }
  $('lines-per-page').value = state.linesPerPage;
  $('lines-num').value = state.linesPerPage;
  $('line-height').value = state.lineHeight;
  $('line-height-num').value = state.lineHeight;
}

function readStateFromUI(changedId) {
  state.pageSize = $('page-size').value;
  $('custom-size').hidden = state.pageSize !== 'custom';
  state.customW = num($('custom-w').value, 148);
  state.customH = num($('custom-h').value, 210);
  state.landscape = $('landscape').checked;
  state.writing = document.querySelector('input[name="writing"]:checked').value;
  state.startSide = document.querySelector('input[name="start-side"]:checked').value;
  state.fontFamily = $('font-family').value;
  state.lockMode = document.querySelector('input[name="lock-mode"]:checked').value;
  state.columns = num($('columns').value, 1);
  state.indent = $('indent').checked;
  state.avoidWidow = $('avoid-widow').checked;
  state.showPageNum = $('show-page-num').checked;
  state.startPageNum = Math.round(num($('start-page-num').value, 1));
  state.pageNumFormat = $('page-num-format').value;
  state.pageNumPos = $('page-num-pos').value;
  state.showTitle = $('show-title').checked;
  state.titleRight = $('title-right').value;
  state.titleLeft = $('title-left').value;
  state.titlePos = $('title-pos').value;
  state.hideFirstHeader = $('hide-first-header').checked;
  state.previewMode = document.querySelector('input[name="preview-mode"]:checked').value;
  state.zoomAuto = $('zoom-auto').checked;
  state.syncCursor = $('sync-cursor').checked;
  state.coverEnabled = $('cover-enabled').checked;
  state.coverMode = $('cover-mode').value;
  state.coverBg = validColor($('cover-bg-text').value) || $('cover-bg').value;
  if (changedId === 'cover-bg') state.coverBg = $('cover-bg').value;
  $('cover-bg').value = state.coverBg;
  if (changedId !== 'cover-bg-text') $('cover-bg-text').value = state.coverBg;
  state.coverCountNumbering = $('cover-count-numbering').checked;
  state.coverOverlay = $('cover-overlay').checked;
  $('cover-overlay-fields').hidden = !state.coverOverlay;
  state.coverTitle = $('cover-title').value;
  state.coverAuthor = $('cover-author').value;
  state.coverTitlePos = $('cover-title-pos').value;
  state.coverTitleColor = validColor($('cover-title-color-text').value) || $('cover-title-color').value;
  if (changedId === 'cover-title-color') state.coverTitleColor = $('cover-title-color').value;
  $('cover-title-color').value = state.coverTitleColor;
  if (changedId !== 'cover-title-color-text') $('cover-title-color-text').value = state.coverTitleColor;
  for (const [id, key, fmt] of SLIDERS) {
    state[key] = num($(`${id}-num`).value, DEFAULT_STATE[key]);
    const out = $(`${id}-out`);
    if (out && id !== 'zoom') out.textContent = fmt(state[key]);
  }
  // 行数を触ったら行数固定、行間を触ったら行間固定へ自動で切り替える
  if (changedId === 'lines-per-page' || changedId === 'lines-num') {
    state.lockMode = 'lines';
    document.querySelector('input[name="lock-mode"][value="lines"]').checked = true;
    state.linesPerPage = clamp(Math.round(num($('lines-num').value, 15)), 1, 80);
  }
  if (changedId === 'line-height' || changedId === 'line-height-num') {
    state.lockMode = 'spacing';
    document.querySelector('input[name="lock-mode"][value="spacing"]').checked = true;
    state.lineHeight = clamp(num($('line-height-num').value, 1.8), 1.0, 4);
  }
}

function validColor(v) {
  return /^#[0-9a-fA-F]{6}$/.test(String(v || '').trim()) ? String(v).trim() : '';
}
function updateCoverThumb() {
  const has = Boolean(state.coverImage);
  $('cover-thumb-wrap').hidden = !has;
  $('cover-remove').hidden = !has;
  if (!has) return;
  $('cover-thumb').src = state.coverImage;
  const m = computeMetrics();
  const pageAspect = (m.pw / m.ph).toFixed(3);
  const imgAspect = state.coverW && state.coverH ? (state.coverW / state.coverH).toFixed(3) : '?';
  $('cover-info').textContent =
    `${state.coverName || '表紙画像'}（${state.coverW}×${state.coverH}px、縦横比 ${imgAspect}）／ ページ ${m.pw}×${m.ph}mm（縦横比 ${pageAspect}）`
    + (imgAspect !== '?' && Math.abs(imgAspect - pageAspect) > 0.03
      ? '。比率が違うため、「全面に敷く」では端が切り取られます。'
      : '。比率がほぼ合っています。');
}

/* 読み込んだ設定・プロジェクトは、想定外の値が混ざっても安全な範囲に丸める */
const FONT_WHITELIST = [
  "'Shippori Mincho','Noto Serif JP',serif",
  "'Noto Serif JP',serif",
  "'Zen Old Mincho','Noto Serif JP',serif",
  "'Noto Sans JP',sans-serif",
  "'Hiragino Mincho ProN','Yu Mincho',serif",
  "'Hiragino Kaku Gothic ProN','Yu Gothic',sans-serif",
];
function sanitizeState(raw) {
  const st = { ...DEFAULT_STATE, ...(raw && typeof raw === 'object' ? raw : {}) };
  const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
  st.pageSize = pick(st.pageSize, [...Object.keys(PAGE_SIZES), 'custom'], 'A5');
  st.writing = pick(st.writing, ['vertical', 'horizontal'], 'vertical');
  st.startSide = pick(st.startSide, ['right', 'left'], 'right');
  st.lockMode = pick(st.lockMode, ['lines', 'spacing'], 'lines');
  st.previewMode = pick(st.previewMode, ['spread', 'single'], 'spread');
  st.coverMode = pick(st.coverMode, ['crop', 'contain', 'inset'], 'crop');
  st.coverTitlePos = pick(st.coverTitlePos, ['top-center', 'center', 'bottom-center', 'right-vertical', 'left-vertical'], 'top-center');
  st.pageNumFormat = pick(st.pageNumFormat, ['plain', 'dash', 'paren'], 'plain');
  const positions = ['top-outer', 'top-center', 'top-inner', 'bottom-outer', 'bottom-center', 'bottom-inner'];
  st.pageNumPos = pick(st.pageNumPos, positions, 'bottom-outer');
  st.titlePos = pick(st.titlePos, positions, 'top-outer');
  st.fontFamily = pick(st.fontFamily, FONT_WHITELIST, DEFAULT_STATE.fontFamily);
  st.coverBg = validColor(st.coverBg) || DEFAULT_STATE.coverBg;
  st.coverTitleColor = validColor(st.coverTitleColor) || DEFAULT_STATE.coverTitleColor;
  const clampNum = (v, min, max, fallback) => clamp(num(v, fallback), min, max);
  st.customW = clampNum(st.customW, 50, 500, 148);
  st.customH = clampNum(st.customH, 50, 500, 210);
  st.fontSize = clampNum(st.fontSize, 5, 30, 10);
  st.letterSpacing = clampNum(st.letterSpacing, -0.1, 0.5, 0);
  st.linesPerPage = clampNum(st.linesPerPage, 1, 80, 15);
  st.lineHeight = clampNum(st.lineHeight, 1, 4, 1.8);
  st.columns = clampNum(st.columns, 1, 3, 1);
  st.columnGap = clampNum(st.columnGap, 0, 60, 8);
  for (const k of ['marginTop', 'marginBottom', 'marginInner', 'marginOuter']) st[k] = clampNum(st[k], 0, 100, 15);
  st.startPageNum = clampNum(st.startPageNum, 0, 99999, 1);
  st.headerSize = clampNum(st.headerSize, 4, 30, 8);
  st.zoom = clampNum(st.zoom, 10, 300, 100);
  st.coverTitleSize = clampNum(st.coverTitleSize, 8, 120, 28);
  st.coverW = clampNum(st.coverW, 0, 100000, 0);
  st.coverH = clampNum(st.coverH, 0, 100000, 0);
  for (const k of ['landscape', 'indent', 'avoidWidow', 'showPageNum', 'showTitle', 'hideFirstHeader',
    'zoomAuto', 'syncCursor', 'coverEnabled', 'coverCountNumbering', 'coverOverlay']) st[k] = Boolean(st[k]);
  for (const k of ['titleRight', 'titleLeft', 'coverTitle', 'coverAuthor', 'coverName']) {
    st[k] = String(st[k] ?? '').slice(0, 200);
  }
  st.coverImage = typeof st.coverImage === 'string' && st.coverImage.startsWith('data:image/') ? st.coverImage : '';
  return st;
}
function sanitizeImages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((im) => im && typeof im.dataUrl === 'string' && im.dataUrl.startsWith('data:image/'))
    .slice(0, 100)
    .map((im, i) => ({
      id: String(im.id || `img-${i}`).slice(0, 80),
      name: String(im.name || `挿絵${i + 1}`).replace(/[\[\]:\n]/g, '').slice(0, 100),
      dataUrl: im.dataUrl,
      mode: ['inline', 'page', 'page-inset'].includes(im.mode) ? im.mode : 'inline',
      span: clamp(Math.round(num(im.span, 8)), 1, 40),
    }));
}

/* ---------------- 保存・復元 ---------------- */
function save() {
  const payload = { state, text: $('source').value, images };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...payload, images: [], state: { ...state, coverImage: '' },
      }));
      if (!saveWarned) {
        saveWarned = true;
        toast('画像が大きいため、画像だけ自動保存できませんでした。プロジェクト保存をご利用ください。');
      }
    } catch (_) { /* 保存できなくても作業は続行 */ }
  }
}
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}
function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    state = sanitizeState(data.state);
    images = sanitizeImages(data.images);
    $('source').value = typeof data.text === 'string' ? data.text : SAMPLE_TEXT;
    return true;
  } catch (_) {
    return false;
  }
}

/* ---------------- 本文編集ヘルパー ---------------- */
function pushUndo() {
  undoStack.push($('source').value);
  if (undoStack.length > 50) undoStack.shift();
  $('undo-btn').disabled = false;
}
function setSource(text, flashParaOffset = null) {
  $('source').value = text;
  render(false);
  saveSoon();
  if (flashParaOffset !== null) {
    const target = [...document.querySelectorAll('[data-line-id]')].find((el) => {
      const info = currentLineMap[num(el.dataset.lineId, -1)];
      return info && info.paraOffset === flashParaOffset;
    });
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.add('flash');
      setTimeout(() => target.classList.remove('flash'), 1600);
    }
  }
}
function insertAt(offset, insertion, message) {
  pushUndo();
  const text = $('source').value;
  const next = text.slice(0, offset) + insertion + text.slice(offset);
  setSource(next, offset + insertion.length);
  if (message) toast(message);
}
function insertMarkerAtCursor(marker) {
  const ta = $('source');
  const pos = ta.selectionStart ?? ta.value.length;
  const before = pos > 0 && ta.value[pos - 1] !== '\n' ? '\n' : '';
  const after = pos < ta.value.length && ta.value[pos] !== '\n' ? '\n' : '';
  insertAt(pos, before + marker + after, `${marker} を入れました`);
  ta.focus();
  const newPos = pos + before.length + marker.length + after.length;
  ta.setSelectionRange(newPos, newPos);
}

/* ---------------- 行クリックのポップオーバー ---------------- */
function hidePopover() { $('line-popover').hidden = true; }
function showPopover(info, x, y) {
  selectedLine = info;
  const pop = $('line-popover');
  const previewText = info.kind === 'image'
    ? `挿絵「${info.name}」`
    : (info.text || '（空行）').slice(0, 40);
  $('line-popover-text').textContent =
    `${info.pageIndex + 1}ページ目：${previewText}${info.text && info.text.length > 40 ? '…' : ''}`;
  $('pop-break').disabled = info.isFirst || info.kind !== 'line';
  pop.hidden = false;
  const w = 300;
  pop.style.left = `${clamp(x + 12, 8, window.innerWidth - w - 8)}px`;
  pop.style.top = `${clamp(y + 12, 8, window.innerHeight - 260)}px`;
}

/* ---------------- 挿絵 ---------------- */
function uniqueImageName(base) {
  let name = base.replace(/[\[\]:\n]/g, '').trim() || '挿絵';
  if (!images.some((im) => im.name === name)) return name;
  let i = 2;
  while (images.some((im) => im.name === `${name}-${i}`)) i += 1;
  return `${name}-${i}`;
}
function addImageFiles(files) {
  const list = [...files].filter((f) => f.type.startsWith('image/'));
  if (!list.length) { toast('画像ファイルが見つかりませんでした'); return; }
  let done = 0;
  for (const file of list) {
    const reader = new FileReader();
    reader.onload = () => {
      const name = uniqueImageName(file.name.replace(/\.[^.]+$/, ''));
      images.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name, dataUrl: reader.result, mode: 'inline', span: 8,
      });
      done += 1;
      if (done === list.length) {
        renderImageList();
        render();
        saveSoon();
        toast(`画像を${list.length}枚追加しました。「カーソル位置に挿入」で本文へ入れられます`);
      }
    };
    reader.readAsDataURL(file);
  }
}
function renderImageList() {
  const wrap = $('image-list');
  if (!images.length) {
    wrap.innerHTML = '<p class="hint">まだ画像がありません。</p>';
    return;
  }
  wrap.innerHTML = images.map((img) => `
    <div class="image-card" data-image-id="${img.id}">
      <img class="thumb" src="${img.dataUrl}" alt="">
      <div class="name">${escapeHtml(img.name)}</div>
      <div class="row">
        <select data-role="mode" aria-label="挿入方法">
          <option value="inline" ${img.mode === 'inline' ? 'selected' : ''}>本文内に挿入</option>
          <option value="page-inset" ${img.mode === 'page-inset' ? 'selected' : ''}>1ページ全面（余白内）</option>
          <option value="page" ${img.mode === 'page' ? 'selected' : ''}>1ページ全面（余白なし）</option>
        </select>
        <label class="mini">行数分 <input data-role="span" type="number" min="1" max="40" step="1" value="${img.span}" ${img.mode !== 'inline' ? 'disabled' : ''}></label>
      </div>
      <div class="row">
        <button type="button" class="btn ghost" data-role="insert" style="flex:1">カーソル位置に挿入</button>
        <button type="button" class="btn ghost" data-role="delete">削除</button>
      </div>
    </div>`).join('');
}

/* ---------------- イベント ---------------- */
function init() {
  if (!load()) $('source').value = SAMPLE_TEXT;
  applyStateToUI();
  renderImageList();
  render(false);

  let renderTimer = null;
  $('source').addEventListener('input', () => {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => { render(); saveSoon(); }, 160);
  });
  $('source').addEventListener('click', () => {
    if (!state.syncCursor) return;
    const pos = $('source').selectionStart;
    let best = null;
    for (const info of currentLineMap) {
      if (info.offset <= pos) best = info;
      else break;
    }
    if (!best) return;
    const el = document.querySelector(`[data-line-id="${currentLineMap.indexOf(best)}"]`);
    if (el) {
      document.querySelectorAll('.line.selected').forEach((n) => n.classList.remove('selected'));
      el.classList.add('selected');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  });

  // 設定変更（スライダーと数値入力の同期を含む）
  document.querySelector('.settings').addEventListener('input', (e) => {
    const id = e.target.id || '';
    if (e.target.type === 'range') {
      const number = $(`${id}-num`) || (id === 'lines-per-page' ? $('lines-num') : null);
      if (number) number.value = e.target.value;
    }
    if (e.target.type === 'number') {
      const range = $(id.replace(/-num$/, '')) || (id === 'lines-num' ? $('lines-per-page') : null);
      if (range && range.type === 'range') range.value = e.target.value;
    }
    readStateFromUI(id);
    render();
    saveSoon();
  });

  document.querySelectorAll('[data-insert]').forEach((btn) => {
    btn.addEventListener('click', () => insertMarkerAtCursor(btn.dataset.insert));
  });

  // プレビューの行クリック
  $('preview').addEventListener('click', (e) => {
    const el = e.target.closest('[data-line-id]');
    if (!el) { hidePopover(); return; }
    const info = currentLineMap[num(el.dataset.lineId, -1)];
    if (!info || info.kind === 'blank') { hidePopover(); return; }
    document.querySelectorAll('.line.selected').forEach((n) => n.classList.remove('selected'));
    el.classList.add('selected');
    // 本文欄のカーソルも合わせる
    const ta = $('source');
    ta.setSelectionRange(info.offset, info.offset);
    showPopover(info, e.clientX, e.clientY);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#line-popover') && !e.target.closest('[data-line-id]')) hidePopover();
  });
  $('pop-close').addEventListener('click', hidePopover);
  $('pop-push').addEventListener('click', () => {
    if (!selectedLine) return;
    // 段落の前に空行を1つ入れる → 段落ごと次のページへ押し出される
    insertAt(selectedLine.paraOffset, '\n', '段落の前に空行を入れました');
  });
  $('pop-break').addEventListener('click', () => {
    if (!selectedLine) return;
    insertAt(selectedLine.offset, '\n', 'この行の位置で改行しました');
  });
  $('pop-pagebreak').addEventListener('click', () => {
    if (!selectedLine) return;
    insertAt(selectedLine.paraOffset, '[[改ページ]]\n', '段落の前で改ページしました');
  });

  $('undo-btn').addEventListener('click', () => {
    const prev = undoStack.pop();
    if (prev === undefined) return;
    $('undo-btn').disabled = undoStack.length === 0;
    setSource(prev);
    toast('元に戻しました');
  });

  $('toggle-editor').addEventListener('click', () => {
    const layout = $('layout');
    layout.classList.toggle('no-editor');
    $('toggle-editor').textContent = layout.classList.contains('no-editor') ? '本文欄を表示' : '本文欄を隠す';
    requestAnimationFrame(() => render(false));
  });

  $('clear-data').addEventListener('click', () => {
    if (!window.confirm('自動保存された原稿・画像・設定をすべて消します。よろしいですか？')) return;
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) { /* 無視 */ }
    state = { ...DEFAULT_STATE };
    images = [];
    undoStack = [];
    $('undo-btn').disabled = true;
    applyStateToUI();
    renderImageList();
    $('source').value = SAMPLE_TEXT;
    render(false);
    toast('保存データを消しました');
  });

  $('reset-settings').addEventListener('click', () => {
    state = { ...DEFAULT_STATE };
    applyStateToUI();
    render(false);
    saveSoon();
    toast('設定を初期値に戻しました（本文と画像はそのままです）');
  });

  // ファイル入出力
  $('txt-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    file.text().then((text) => {
      pushUndo();
      setSource(text.replace(/\r\n?/g, '\n'));
      toast(`「${file.name}」を読み込みました`);
    });
    e.target.value = '';
  });
  $('export-txt').addEventListener('click', () => {
    const name = (state.titleRight || 'novel').replace(/[\\/:*?"<>|]/g, '_');
    download(`${name}.txt`, new Blob([$('source').value], { type: 'text/plain;charset=utf-8' }));
  });
  $('export-project').addEventListener('click', () => {
    const name = (state.titleRight || 'novel').replace(/[\\/:*?"<>|]/g, '_');
    const payload = { app: 'novel-pdf-maker', version: 1, state, text: $('source').value, images };
    download(`${name}.project.json`, new Blob([JSON.stringify(payload)], { type: 'application/json' }));
    toast('プロジェクトを保存しました（設定・本文・画像入り）');
  });
  $('project-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    file.text().then((raw) => {
      try {
        const data = JSON.parse(raw);
        pushUndo();
        state = sanitizeState(data.state);
        images = sanitizeImages(data.images);
        applyStateToUI();
        renderImageList();
        setSource(typeof data.text === 'string' ? data.text : '');
        toast('プロジェクトを読み込みました');
      } catch (_) {
        toast('プロジェクトファイルとして読み込めませんでした');
      }
    });
    e.target.value = '';
  });

  // 挿絵
  $('image-file').addEventListener('change', (e) => {
    addImageFiles(e.target.files);
    e.target.value = '';
  });
  $('image-list').addEventListener('input', (e) => {
    const card = e.target.closest('[data-image-id]');
    if (!card) return;
    const img = images.find((im) => im.id === card.dataset.imageId);
    if (!img) return;
    if (e.target.dataset.role === 'mode') { img.mode = e.target.value; renderImageList(); }
    if (e.target.dataset.role === 'span') img.span = clamp(Math.round(num(e.target.value, 8)), 1, 40);
    render();
    saveSoon();
  });
  $('image-list').addEventListener('click', (e) => {
    const card = e.target.closest('[data-image-id]');
    if (!card) return;
    const img = images.find((im) => im.id === card.dataset.imageId);
    if (!img) return;
    if (e.target.dataset.role === 'insert') insertMarkerAtCursor(`[[挿絵:${img.name}]]`);
    if (e.target.dataset.role === 'delete') {
      images = images.filter((im) => im.id !== img.id);
      renderImageList();
      render();
      saveSoon();
      toast(`画像「${img.name}」を削除しました（本文中のマーカーは残っています）`);
    }
  });

  // 表紙
  $('cover-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        state.coverImage = reader.result;
        state.coverName = file.name;
        state.coverW = img.naturalWidth;
        state.coverH = img.naturalHeight;
        state.coverEnabled = true;
        $('cover-enabled').checked = true;
        updateCoverThumb();
        render(false);
        saveSoon();
        toast('表紙を設定しました');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  $('cover-remove').addEventListener('click', () => {
    state.coverImage = '';
    state.coverName = '';
    state.coverW = 0;
    state.coverH = 0;
    updateCoverThumb();
    render();
    saveSoon();
    toast('表紙画像を外しました');
  });

  // ドラッグ＆ドロップ
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      dragDepth += 1;
      document.body.classList.add('dragging');
    }
  });
  document.addEventListener('dragleave', () => {
    dragDepth -= 1;
    if (dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); }
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    const txt = files.find((f) => f.name.endsWith('.txt'));
    if (txt && files.length === 1) {
      txt.text().then((text) => { pushUndo(); setSource(text.replace(/\r\n?/g, '\n')); });
    } else {
      addImageFiles(files);
    }
  });

  // PDF出力（ブラウザの印刷 → PDF保存）
  const doPrint = () => {
    render(false);
    const originalTitle = document.title;
    document.title = state.titleRight || '小説';
    setTimeout(() => {
      window.print();
      document.title = originalTitle;
    }, 60);
  };
  $('print-btn').addEventListener('click', () => {
    let hideGuide = false;
    try { hideGuide = localStorage.getItem('tatehonHidePrintGuide') === '1'; } catch (_) { /* 無視 */ }
    if (hideGuide) { doPrint(); return; }
    const m = computeMetrics();
    $('print-guide-paper').textContent = `${state.pageSize === 'custom' ? 'カスタム' : state.pageSize}（${m.pw} × ${m.ph}mm）`;
    $('print-guide').showModal();
  });
  $('print-guide-cancel').addEventListener('click', () => $('print-guide').close());
  $('print-guide-go').addEventListener('click', () => {
    if ($('print-guide-hide').checked) {
      try { localStorage.setItem('tatehonHidePrintGuide', '1'); } catch (_) { /* 無視 */ }
    }
    $('print-guide').close();
    doPrint();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (!state.zoomAuto) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => render(), 200);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hidePopover();
  });
}

document.addEventListener('DOMContentLoaded', init);
