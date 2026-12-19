// Assemble translated sections into Markdown, HTML and (optionally) PDF.
//
// Usage: node scripts/assemble_book.mjs [groupKey | --section groupKey] [--no-pdf]
//
// With no group key, builds one output per manifest group plus the full book
// (named config.assembly.fullBookSlug). PDF rendering uses a headless
// Chromium-based browser (Edge / Chrome / Chromium) — set
// config.assembly.browserPath or the BROWSER_PATH env var to override detection.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig, loadManifest, fromRel } from './lib/config.mjs';

const { cfg, positional, flags, sectionFilter } = loadConfig();
const OUTPUT_DIR = cfg.abs.outputDir;
const manifest = loadManifest(cfg);
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const bookArg = sectionFilter || positional[0] || null;
const skipPdf = Boolean(flags['no-pdf']);

const BROWSER_CANDIDATES = [
  cfg.assembly.browserPath,
  process.env.BROWSER_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
].filter(Boolean);
const BROWSER_PATH = BROWSER_CANDIDATES.find((p) => fs.existsSync(p)) || null;

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineMd(text) {
  let s = escapeHtml(text);
  // Bold + italic
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  // Bold
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  // Underscore italic (only word-bounded)
  s = s.replace(/(^|[\s(“‘])_([^_\n]+)_(?=[\s.,!?;:)”’]|$)/g, '$1<em>$2</em>');
  return s;
}

function mdToHtmlBody(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inBlockquote = false;
  let para = [];

  const flushPara = () => {
    if (para.length === 0) return;
    const text = para.join(' ').trim();
    para = [];
    if (!text) return;
    out.push(`<p>${inlineMd(text)}</p>`);
  };

  const closeQuote = () => {
    if (inBlockquote) {
      out.push('</blockquote>');
      inBlockquote = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushPara();
      closeQuote();
      continue;
    }

    if (/^(\*{3,}|-{3,}|_{3,})$/.test(line)) {
      flushPara();
      closeQuote();
      out.push('<hr class="scene-break" />');
      continue;
    }

    const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (hMatch) {
      flushPara();
      closeQuote();
      const level = hMatch[1].length;
      const content = inlineMd(hMatch[2].trim());
      if (level === 1) {
        out.push(`<h1 class="book-title">${content}</h1>`);
      } else if (level === 2) {
        out.push(`<h2 class="chapter-title">${content}</h2>`);
      } else {
        out.push(`<h${level}>${content}</h${level}>`);
      }
      continue;
    }

    if (line.startsWith('>')) {
      flushPara();
      if (!inBlockquote) {
        out.push('<blockquote>');
        inBlockquote = true;
      }
      const qLine = line.replace(/^>\s?/, '').trim();
      if (qLine) {
        out.push(`<p>${inlineMd(qLine)}</p>`);
      }
      continue;
    }

    closeQuote();
    para.push(line);
  }

  flushPara();
  closeQuote();
  return out.join('\n');
}

function wrapHtmlDocument(title, subtitle, bodyHtml, tocItems) {
  const tocHtml = tocItems.length > 0
    ? `<nav class="toc">
        <h2>${escapeHtml(cfg.assembly.tocTitle)}</h2>
        <ol>
          ${tocItems.map((item) => `<li class="toc-l${item.level}"><a href="#${item.id}">${escapeHtml(item.label)}</a></li>`).join('\n          ')}
        </ol>
      </nav>`
    : '';

  return `<!DOCTYPE html>
<html lang="${escapeHtml(cfg.targetLanguage)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page {
      size: ${cfg.assembly.pageSize};
      margin: 18mm 15mm 20mm 15mm;
      @bottom-center {
        content: counter(page);
        font-family: Georgia, "Palatino Linotype", serif;
        font-size: 9pt;
        color: #555;
      }
    }
    * { box-sizing: border-box; }
    body {
      font-family: Georgia, "Palatino Linotype", "Book Antiqua", Palatino, serif;
      font-size: 10.5pt;
      line-height: 1.58;
      color: #1a1a1a;
      background: #fdfbf7;
      margin: 0 auto;
      padding: 2rem 1.5rem;
      max-width: 44rem;
      text-align: justify;
      hyphens: auto;
    }
    .cover {
      text-align: center;
      padding: 6rem 1rem 5rem;
      page-break-after: always;
      border-bottom: 1px solid #d4cfc4;
      margin-bottom: 2rem;
    }
    .cover .series {
      font-size: 0.85rem;
      letter-spacing: 0.25em;
      text-transform: uppercase;
      color: #6b2c2c;
      margin-bottom: 1.5rem;
    }
    .cover h1 {
      font-size: 2.3rem;
      letter-spacing: 0.08em;
      margin: 0.5rem 0 1rem;
      color: #111;
    }
    .cover .subtitle {
      font-size: 1.05rem;
      font-style: italic;
      color: #444;
      margin-bottom: 2.5rem;
    }
    .cover .author {
      font-size: 1.15rem;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #222;
    }
    .cover .note {
      margin-top: 3rem;
      font-size: 0.82rem;
      color: #777;
    }
    .toc {
      page-break-after: always;
      margin: 1rem 0 2rem;
    }
    .toc h2 {
      text-align: center;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-size: 1.2rem;
      color: #6b2c2c;
      margin-bottom: 1.5rem;
    }
    .toc ol {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .toc li {
      margin: 0.3rem 0;
      border-bottom: 1px dotted #d8d2c7;
      padding-bottom: 0.15rem;
    }
    .toc li.toc-l1 {
      margin-top: 0.9rem;
      font-weight: bold;
      letter-spacing: 0.05em;
      border-bottom: 1px solid #c5beb1;
    }
    .toc li.toc-l2 {
      padding-left: 1.2rem;
      font-size: 0.94rem;
    }
    .toc a {
      text-decoration: none;
      color: #1f1f1f;
    }
    section.chapter {
      margin-bottom: 1.5rem;
    }
    section.book-start {
      page-break-before: always;
      text-align: center;
      padding: 5rem 1rem 3rem;
      page-break-after: always;
    }
    section.book-start h1 {
      font-size: 1.9rem;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: #111;
      border-top: 2px solid #6b2c2c;
      border-bottom: 2px solid #6b2c2c;
      display: inline-block;
      padding: 0.8rem 1.8rem;
    }
    h1.book-title {
      font-size: 1.65rem;
      letter-spacing: 0.08em;
      text-align: center;
      margin: 2rem 0 1.2rem;
      color: #111;
      page-break-before: always;
    }
    h2.chapter-title {
      font-size: 1.25rem;
      letter-spacing: 0.06em;
      text-align: center;
      margin: 2.2rem 0 1.2rem;
      color: #3a1a1a;
      page-break-before: always;
      page-break-after: avoid;
    }
    h3, h4 {
      text-align: center;
      letter-spacing: 0.04em;
      color: #333;
      page-break-after: avoid;
    }
    p {
      margin: 0 0 0.42em;
      text-indent: 1.4em;
      orphans: 2;
      widows: 2;
    }
    h1 + p, h2 + p, h3 + p, hr + p, blockquote p {
      text-indent: 0;
    }
    hr.scene-break {
      border: none;
      text-align: center;
      margin: 1.4rem 0;
      height: auto;
    }
    hr.scene-break::after {
      content: "✦   ✦   ✦";
      font-size: 0.85rem;
      color: #6b2c2c;
      letter-spacing: 0.3em;
    }
    blockquote {
      margin: 1rem 1.5rem;
      padding: 0.6rem 1rem;
      border-left: 3px solid #6b2c2c;
      background: #f5f1e8;
      font-size: 0.96em;
      color: #2b2b2b;
    }
    @media print {
      body {
        background: #fff;
        padding: 0;
        max-width: none;
      }
      .cover {
        border-bottom: none;
      }
    }
  </style>
</head>
<body>
  <header class="cover">
    ${cfg.series ? `<div class="series">${escapeHtml(cfg.series)}</div>` : ''}
    <h1>${escapeHtml(title)}</h1>
    ${subtitle ? `<div class="subtitle">${escapeHtml(subtitle)}</div>` : ''}
    ${cfg.author ? `<div class="author">${escapeHtml(cfg.author)}</div>` : ''}
    ${cfg.assembly.coverNote ? `<div class="note">${escapeHtml(cfg.assembly.coverNote)}</div>` : ''}
  </header>
  ${tocHtml}
  <main>
    ${bodyHtml}
  </main>
</body>
</html>`;
}

function renderPdf(htmlPath, pdfPath) {
  if (skipPdf) return;
  if (!BROWSER_PATH) {
    console.warn('No Chromium-based browser found; PDF generation skipped (set assembly.browserPath).');
    return;
  }
  const fileUrl = pathToFileURL(htmlPath).href;
  execFileSync(
    BROWSER_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-pdf-header-footer',
      `--print-to-pdf=${pdfPath}`,
      fileUrl,
    ],
    { stdio: 'pipe', timeout: 600000 }
  );
  const size = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0;
  console.log(`  PDF: ${pdfPath} (${(size / 1024).toFixed(1)} KB)`);
}

function buildOutput(slug, title, subtitle, sections) {
  const available = sections.filter((s) => fs.existsSync(fromRel(cfg, s.targetFile)));
  if (available.length === 0) {
    console.log(`  [${slug}] No translated sections, skipped.`);
    return;
  }

  const mdParts = [`# ${title}\n`];
  if (cfg.author) mdParts.push(`*${cfg.author}*\n`);
  const htmlParts = [];
  const tocItems = [];
  let lastBook = null;
  let idx = 0;

  for (const sec of available) {
    const content = fs.readFileSync(fromRel(cfg, sec.targetFile), 'utf8').trim();
    if (!content) continue;

    // Group separator for multi-part books
    if (sec.book !== lastBook) {
      lastBook = sec.book;
      const bId = `book-${++idx}`;
      if (sections.some((x) => x.book !== sec.book)) {
        tocItems.push({ level: 1, id: bId, label: sec.bookTitle });
        mdParts.push(`\n---\n\n# ${sec.bookTitle}\n`);
        htmlParts.push(`<section class="book-start" id="${bId}"><h1>${escapeHtml(sec.bookTitle)}</h1></section>`);
      }
    }

    const secId = `sec-${++idx}`;
    const headingMatch = content.match(/^#{1,2}\s+(.*)$/m);
    const label = headingMatch ? headingMatch[1].trim() : sec.title;
    // Continuation parts (part > 1) have no heading and no TOC entry of their own;
    // their body paragraphs are simply concatenated after the previous part.
    const prev = tocItems[tocItems.length - 1];
    if (!(sec.part > 1) && (!prev || prev.label !== label)) {
      tocItems.push({ level: 2, id: secId, label });
    }

    mdParts.push(`\n\n${content}\n`);
    htmlParts.push(`<section class="chapter" id="${secId}">\n${mdToHtmlBody(content)}\n</section>`);
  }

  const mdPath = path.join(OUTPUT_DIR, `${slug}.md`);
  const htmlPath = path.join(OUTPUT_DIR, `${slug}.html`);
  const pdfPath = path.join(OUTPUT_DIR, `${slug}.pdf`);

  fs.writeFileSync(mdPath, mdParts.join('\n'), 'utf8');
  fs.writeFileSync(htmlPath, wrapHtmlDocument(title, subtitle, htmlParts.join('\n'), tocItems), 'utf8');
  console.log(`\n✓ Assembled: ${slug} (${available.length}/${sections.length} sections)`);
  console.log(`  MD : ${mdPath}`);
  console.log(`  HTML: ${htmlPath}`);
  try {
    renderPdf(htmlPath, pdfPath);
  } catch (err) {
    console.warn(`  ! PDF generation failed (${slug}): ${err.message}`);
  }
}

const partSubtitle =
  cfg.assembly.partSubtitle || [cfg.bookTitle, cfg.targetLanguageName].filter(Boolean).join(' — ');

if (bookArg) {
  const secs = manifest.sections.filter((s) => s.book === bookArg);
  if (secs.length === 0) {
    console.error(`Group not found in manifest: ${bookArg}`);
    process.exit(1);
  }
  buildOutput(bookArg, secs[0].bookTitle, partSubtitle, secs);
} else {
  // Build each group that has any translated section
  const bookOrder = [...new Set(manifest.sections.map((s) => s.book))];
  for (const bKey of bookOrder) {
    const secs = manifest.sections.filter((s) => s.book === bKey);
    buildOutput(bKey, secs[0].bookTitle, partSubtitle, secs);
  }
  // Build the full book
  buildOutput(cfg.assembly.fullBookSlug, cfg.bookTitle, cfg.bookSubtitle, manifest.sections);
}
