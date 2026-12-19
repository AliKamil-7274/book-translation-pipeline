// PDF extraction + chunking.
//
// Usage: node scripts/extract_pdf.mjs [--config config.json] [--input-pdf book.pdf]
//        [--source-dir source] [--manifest manifest.json] [--max-words 5500] [--clean]
//
// --clean   delete a non-empty source directory before extracting (otherwise the
//           script refuses to run so existing work is never destroyed).
//
// Reads the PDF outline (bookmarks), maps top-level entries to "groups"
// defined in config.extraction.groups, extracts the text with a built-in
// pure-Node PDF parser, splits long sections into translation-sized parts and
// writes a manifest that tracks every part through its lifecycle.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { loadConfig, toRel, compilePattern, escapeRegExp } from './lib/config.mjs';

const { cfg, flags } = loadConfig();

const PDF_FILE = cfg.abs.inputPdf;
const SOURCE_DIR = cfg.abs.sourceDir;
const MANIFEST_PATH = cfg.abs.manifestPath;
const MAX_WORDS_PER_PART = cfg.maxWordsPerPart;
const EXTRACTION = cfg.extraction;

if (!Array.isArray(EXTRACTION.groups) || EXTRACTION.groups.length === 0) {
  console.error(
    'No extraction.groups defined. Copy config.example.json to config.json and describe your\n' +
      'book\'s top-level outline entries (see README, "Configuration").'
  );
  process.exit(1);
}

// Each group maps a top-level PDF bookmark to a folder key and display title.
const BOOK_MAP = EXTRACTION.groups.map((g) => ({
  match: compilePattern(g.match, g.flags ?? 'i'),
  key: g.key,
  title: g.title,
}));

const SKIP_TITLES = EXTRACTION.skipTitles.map((p) => compilePattern(p, 'i'));
const STOP_TITLE_RE = EXTRACTION.stopTitlePattern ? compilePattern(EXTRACTION.stopTitlePattern, 'i') : null;

// Running headers repeat at the top of pages: derive them from group titles,
// the book title, the author and any extra configured patterns.
const headerLiterals = [
  ...EXTRACTION.groups.map((g) => g.title),
  cfg.bookTitle,
  cfg.author,
].filter(Boolean);
const HEADER_RE = new RegExp(
  '^(?:' +
    [
      ...headerLiterals.map(escapeRegExp),
      ...EXTRACTION.runningHeaderPatterns,
    ].join('|') +
    ')$',
  'i'
);

function slugify(str) {
  const base = str
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  // Slice by code point so surrogate pairs are never cut in half.
  return Array.from(base).slice(0, 48).join('').replace(/_+$/g, '') || 'section';
}

function countWords(text) {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node PDF Parser (objects, pages, outlines, ToUnicode, content)
// ---------------------------------------------------------------------------

function indexPdfObjects(buf) {
  const s = buf.toString('latin1');
  const objects = new Map();
  const re = /(?:^|[\r\n])(\d+)\s+0\s+obj\b/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const objNum = Number(m[1]);
    const bodyStart = m.index + m[0].length;
    const endObjIdx = s.indexOf('endobj', bodyStart);
    if (endObjIdx === -1) continue;
    const body = s.slice(bodyStart, endObjIdx);
    const streamMarker = body.indexOf('stream');
    let dict = body;
    let streamStart = -1;
    let streamEnd = -1;

    if (streamMarker !== -1) {
      // Ensure "stream" is not inside a literal dict word (like /Substream)
      const before = body.slice(0, streamMarker);
      if (/[>\s\]]$/.test(before)) {
        const afterStream = streamMarker + 6;
        let dataOffset = afterStream;
        if (body[dataOffset] === '\r' && body[dataOffset + 1] === '\n') {
          dataOffset += 2;
        } else if (body[dataOffset] === '\n' || body[dataOffset] === '\r') {
          dataOffset += 1;
        }
        const endStreamRel = body.lastIndexOf('endstream');
        if (endStreamRel !== -1 && endStreamRel >= dataOffset) {
          dict = before;
          streamStart = bodyStart + dataOffset;
          streamEnd = bodyStart + endStreamRel;
          // Trim trailing EOL before endstream
          while (
            streamEnd > streamStart &&
            (buf[streamEnd - 1] === 0x0a || buf[streamEnd - 1] === 0x0d)
          ) {
            streamEnd--;
          }
        }
      }
    }
    objects.set(objNum, { num: objNum, dict, streamStart, streamEnd });
  }
  return objects;
}

function getStreamData(buf, obj) {
  if (!obj || obj.streamStart < 0) return null;
  const raw = buf.subarray(obj.streamStart, obj.streamEnd);
  if (/\/FlateDecode\b/.test(obj.dict)) {
    try {
      return zlib.inflateSync(raw);
    } catch {
      try {
        // Fallback: allow trailing garbage or missing zlib checksum
        return zlib.inflateRawSync(raw.subarray(2));
      } catch {
        return raw;
      }
    }
  }
  return raw;
}

function extractBalancedDict(str, startIdx) {
  let depth = 0;
  let i = startIdx;
  let inStr = false;
  while (i < str.length) {
    const ch = str[i];
    if (inStr) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === ')') inStr = false;
      i++;
      continue;
    }
    if (ch === '(') {
      inStr = true;
      i++;
      continue;
    }
    if (ch === '<' && str[i + 1] === '<') {
      depth++;
      i += 2;
      continue;
    }
    if (ch === '>' && str[i + 1] === '>') {
      depth--;
      i += 2;
      if (depth === 0) return str.slice(startIdx, i);
      continue;
    }
    i++;
  }
  return str.slice(startIdx);
}

function getSubDict(objects, dict, key) {
  const re = new RegExp(`/${key}\\s*`);
  const m = re.exec(dict);
  if (!m) return null;
  const rest = dict.slice(m.index + m[0].length);
  if (rest.startsWith('<<')) {
    return extractBalancedDict(rest, 0);
  }
  const refM = rest.match(/^(\d+)\s+0\s+R\b/);
  if (refM) {
    const target = objects.get(Number(refM[1]));
    return target ? target.dict : null;
  }
  return null;
}

function getRef(dict, key) {
  const re = new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R\\b`);
  const m = re.exec(dict);
  return m ? Number(m[1]) : null;
}

function getRefsArray(dict, key) {
  const re = new RegExp(`/${key}\\s*\\[([^\\]]*)\\]`);
  const m = re.exec(dict);
  if (!m) return [];
  return [...m[1].matchAll(/(\d+)\s+0\s+R/g)].map((x) => Number(x[1]));
}

function decodePdfLiteralString(rawLatin1) {
  // Unescape PDF literal string escapes to byte array
  const bytes = [];
  for (let i = 0; i < rawLatin1.length; i++) {
    const c = rawLatin1[i];
    if (c === '\\' && i + 1 < rawLatin1.length) {
      const next = rawLatin1[++i];
      if (next === 'n') bytes.push(0x0a);
      else if (next === 'r') bytes.push(0x0d);
      else if (next === 't') bytes.push(0x09);
      else if (next === 'b') bytes.push(0x08);
      else if (next === 'f') bytes.push(0x0c);
      else if (next === '(' || next === ')' || next === '\\') bytes.push(next.charCodeAt(0));
      else if (next === '\r') {
        if (rawLatin1[i + 1] === '\n') i++;
      } else if (next === '\n') {
        // line continuation
      } else if (next >= '0' && next <= '7') {
        let oct = next;
        for (let k = 0; k < 2 && i + 1 < rawLatin1.length; k++) {
          const d = rawLatin1[i + 1];
          if (d >= '0' && d <= '7') {
            oct += d;
            i++;
          } else break;
        }
        bytes.push(parseInt(oct, 8) & 0xff);
      } else {
        bytes.push(next.charCodeAt(0));
      }
    } else {
      bytes.push(c.charCodeAt(0) & 0xff);
    }
  }
  const b = Buffer.from(bytes);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < b.length; i += 2) {
      out += String.fromCharCode((b[i] << 8) | b[i + 1]);
    }
    return out;
  }
  return b.toString('latin1');
}

function readPdfStringField(dict, key) {
  const idx = dict.search(new RegExp(`/${key}\\s*[<(]`));
  if (idx === -1) return '';
  const openPos = dict.slice(idx).search(/[<(]/) + idx;
  const opener = dict[openPos];
  if (opener === '<') {
    const closePos = dict.indexOf('>', openPos + 1);
    if (closePos === -1) return '';
    const hex = dict.slice(openPos + 1, closePos).replace(/\s+/g, '');
    const b = Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex');
    if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
      let out = '';
      for (let i = 2; i + 1 < b.length; i += 2) {
        out += String.fromCharCode((b[i] << 8) | b[i + 1]);
      }
      return out;
    }
    return b.toString('latin1');
  }
  // Literal string (...)
  let depth = 1;
  let i = openPos + 1;
  while (i < dict.length && depth > 0) {
    const ch = dict[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    i++;
  }
  return decodePdfLiteralString(dict.slice(openPos + 1, i - 1));
}

function findCatalog(objects) {
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) return obj;
  }
  throw new Error('PDF /Catalog not found.');
}

function collectPages(objects, pageNodeNum, out = []) {
  const node = objects.get(pageNodeNum);
  if (!node) return out;
  if (/\/Type\s*\/Pages\b/.test(node.dict)) {
    const kids = getRefsArray(node.dict, 'Kids');
    for (const k of kids) collectPages(objects, k, out);
  } else if (/\/Type\s*\/Page\b/.test(node.dict)) {
    out.push(node.num);
  }
  return out;
}

function collectNameDests(objects, nodeNum, map = new Map()) {
  const node = objects.get(nodeNum);
  if (!node) return map;
  const kids = getRefsArray(node.dict, 'Kids');
  for (const k of kids) collectNameDests(objects, k, map);

  const namesMatch = node.dict.match(/\/Names\s*\[([\s\S]*)\]/);
  if (namesMatch) {
    const body = namesMatch[1];
    // Match pairs: (name) <ref or array>
    const re = /\(([^)\\]*(?:\\.[^)\\]*)*)\)\s*(?:(\d+)\s+0\s+R|\[([^\]]*)\])/g;
    let m;
    while ((m = re.exec(body)) !== null) {
      const name = decodePdfLiteralString(m[1]);
      if (m[2]) {
        const refObj = objects.get(Number(m[2]));
        if (refObj) {
          const pm = refObj.dict.match(/(\d+)\s+0\s+R/);
          if (pm) map.set(name, Number(pm[1]));
        }
      } else if (m[3]) {
        const pm = m[3].match(/(\d+)\s+0\s+R/);
        if (pm) map.set(name, Number(pm[1]));
      }
    }
  }
  return map;
}

function collectOutline(objects, catalog, pageObjToIdx) {
  const outlinesNum = getRef(catalog.dict, 'Outlines');
  if (!outlinesNum) return [];
  const outlinesObj = objects.get(outlinesNum);
  if (!outlinesObj) return [];

  // Optional /Names /Dests map
  const nameDests = new Map();
  const namesDict = getSubDict(objects, catalog.dict, 'Names');
  if (namesDict) {
    const destsNum = getRef(namesDict, 'Dests');
    if (destsNum) collectNameDests(objects, destsNum, nameDests);
  }

  function resolveDestPageIdx(itemDict) {
    // Direct /Dest array
    let m = itemDict.match(/\/Dest\s*\[\s*(\d+)\s+0\s+R/);
    if (m) return pageObjToIdx.get(Number(m[1])) ?? null;

    // Action /A << /D [...] >>
    const aDict = getSubDict(objects, itemDict, 'A');
    if (aDict) {
      m = aDict.match(/\/D\s*\[\s*(\d+)\s+0\s+R/);
      if (m) return pageObjToIdx.get(Number(m[1])) ?? null;
      const dRef = getRef(aDict, 'D');
      if (dRef) {
        const dObj = objects.get(dRef);
        if (dObj) {
          m = dObj.dict.match(/\[\s*(\d+)\s+0\s+R/);
          if (m) return pageObjToIdx.get(Number(m[1])) ?? null;
        }
      }
      const dName = readPdfStringField(aDict, 'D');
      if (dName && nameDests.has(dName)) {
        return pageObjToIdx.get(nameDests.get(dName)) ?? null;
      }
    }

    const dName = readPdfStringField(itemDict, 'Dest');
    if (dName && nameDests.has(dName)) {
      return pageObjToIdx.get(nameDests.get(dName)) ?? null;
    }
    return null;
  }

  const out = [];
  function walk(itemNum, depth) {
    let cur = itemNum;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const obj = objects.get(cur);
      if (!obj) break;
      const title = readPdfStringField(obj.dict, 'Title').replace(/\s+/g, ' ').trim();
      const pageIndex = resolveDestPageIdx(obj.dict);
      out.push({ title, depth, pageIndex });
      const firstChild = getRef(obj.dict, 'First');
      if (firstChild) walk(firstChild, depth + 1);
      cur = getRef(obj.dict, 'Next');
    }
  }

  const first = getRef(outlinesObj.dict, 'First');
  if (first) walk(first, 0);
  return out;
}

// ---------------------------------------------------------------------------
// ToUnicode CMap Parsing
// ---------------------------------------------------------------------------

function hexToUnicode(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  if (clean.length === 4) {
    return String.fromCharCode(parseInt(clean, 16));
  }
  if (clean.length % 4 === 0) {
    let s = '';
    for (let i = 0; i < clean.length; i += 4) {
      s += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
    }
    return s;
  }
  return String.fromCodePoint(parseInt(clean, 16) || 0x20);
}

function parseToUnicode(cmapText) {
  const map = new Map();
  let codeBytes = 2;
  const cs = cmapText.match(/begincodespacerange\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
  if (cs) codeBytes = Math.max(1, Math.round(cs[1].length / 2));

  // bfchar
  const bfcharBlocks = cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const blk of bfcharBlocks) {
    const pairs = blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const p of pairs) {
      map.set(parseInt(p[1], 16), hexToUnicode(p[2]));
    }
  }

  // bfrange
  const bfrangeBlocks = cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const blk of bfrangeBlocks) {
    const body = blk[1];
    // Array form: <lo> <hi> [ <u1> <u2> ... ]
    const arrRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g;
    let m;
    while ((m = arrRe.exec(body)) !== null) {
      const lo = parseInt(m[1], 16);
      const vals = [...m[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => hexToUnicode(x[1]));
      for (let i = 0; i < vals.length; i++) {
        map.set(lo + i, vals[i]);
      }
    }
    // Sequential form: <lo> <hi> <start>
    const seqRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    while ((m = seqRe.exec(body)) !== null) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      const start = parseInt(m[3], 16);
      const span = Math.min(Math.max(0, hi - lo), 1024);
      for (let i = 0; i <= span; i++) {
        if (m[3].length > 4) {
          const base = m[3].slice(0, -4);
          const low = parseInt(m[3].slice(-4), 16) + i;
          map.set(lo + i, hexToUnicode(base + low.toString(16).padStart(4, '0')));
        } else {
          const cp = start + i;
          if (cp >= 0 && cp <= 0x10ffff) {
            map.set(lo + i, String.fromCodePoint(cp));
          }
        }
      }
    }
  }

  return { map, codeBytes };
}

function getFontMapForPage(buf, objects, pageObj, fontCache) {
  const resDict = getSubDict(objects, pageObj.dict, 'Resources');
  if (!resDict) return new Map();
  const fontDict = getSubDict(objects, resDict, 'Font');
  if (!fontDict) return new Map();

  const pageFonts = new Map();
  const re = /\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+0\s+R\b/g;
  let m;
  while ((m = re.exec(fontDict)) !== null) {
    const alias = m[1];
    const fontObjNum = Number(m[2]);
    if (!fontCache.has(fontObjNum)) {
      const fObj = objects.get(fontObjNum);
      let info = { map: new Map(), codeBytes: 1 };
      if (fObj) {
        const toUniNum = getRef(fObj.dict, 'ToUnicode');
        if (toUniNum) {
          const data = getStreamData(buf, objects.get(toUniNum));
          if (data) info = parseToUnicode(data.toString('latin1'));
        }
      }
      fontCache.set(fontObjNum, info);
    }
    pageFonts.set(alias, fontCache.get(fontObjNum));
  }
  return pageFonts;
}

// ---------------------------------------------------------------------------
// Content Stream Tokenizer & Text Extractor
// ---------------------------------------------------------------------------

function decodeHexOperand(hex, fontInfo) {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  if (!fontInfo || fontInfo.map.size === 0) {
    return Buffer.from(clean.length % 2 ? clean + '0' : clean, 'hex').toString('latin1');
  }
  const step = fontInfo.codeBytes * 2;
  let out = '';
  for (let i = 0; i + step <= clean.length; i += step) {
    const code = parseInt(clean.slice(i, i + step), 16);
    const ch = fontInfo.map.get(code);
    if (ch !== undefined) out += ch;
    else if (code === 0x03 || code === 0x20) out += ' ';
  }
  return out;
}

function decodeLitOperand(raw, fontInfo) {
  // Unescape bytes
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' && i + 1 < raw.length) {
      const n = raw[++i];
      if (n === 'n') bytes.push(10);
      else if (n === 'r') bytes.push(13);
      else if (n === 't') bytes.push(9);
      else if (n === 'b') bytes.push(8);
      else if (n === 'f') bytes.push(12);
      else if (n === '(' || n === ')' || n === '\\') bytes.push(n.charCodeAt(0));
      else if (n >= '0' && n <= '7') {
        let oct = n;
        for (let k = 0; k < 2 && i + 1 < raw.length; k++) {
          if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
          else break;
        }
        bytes.push(parseInt(oct, 8) & 0xff);
      } else bytes.push(n.charCodeAt(0));
    } else {
      bytes.push(c.charCodeAt(0) & 0xff);
    }
  }
  if (fontInfo && fontInfo.map.size > 0) {
    const step = fontInfo.codeBytes;
    let out = '';
    for (let i = 0; i + step <= bytes.length; i += step) {
      let code = 0;
      for (let b = 0; b < step; b++) code = (code << 8) | bytes[i + b];
      const ch = fontInfo.map.get(code);
      if (ch !== undefined) out += ch;
      else if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
    }
    return out;
  }
  return Buffer.from(bytes).toString('latin1');
}

function parseBtBlock(block, pageFonts) {
  const tokens = [];
  let i = 0;
  const n = block.length;
  while (i < n) {
    const c = block[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '%') {
      while (i < n && block[i] !== '\n' && block[i] !== '\r') i++;
      continue;
    }
    if (c === '<' && block[i + 1] !== '<') {
      const end = block.indexOf('>', i + 1);
      if (end === -1) break;
      tokens.push({ t: 'hex', v: block.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (c === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < n && depth > 0) {
        if (block[j] === '\\') {
          j += 2;
          continue;
        }
        if (block[j] === '(') depth++;
        else if (block[j] === ')') depth--;
        j++;
      }
      tokens.push({ t: 'lit', v: block.slice(i + 1, j - 1) });
      i = j;
      continue;
    }
    if (c === '[') {
      const arr = [];
      i++;
      while (i < n && block[i] !== ']') {
        if (/\s/.test(block[i])) {
          i++;
          continue;
        }
        if (block[i] === '<') {
          const end = block.indexOf('>', i + 1);
          if (end === -1) break;
          arr.push({ t: 'hex', v: block.slice(i + 1, end) });
          i = end + 1;
        } else if (block[i] === '(') {
          let depth = 1;
          let j = i + 1;
          while (j < n && depth > 0) {
            if (block[j] === '\\') {
              j += 2;
              continue;
            }
            if (block[j] === '(') depth++;
            else if (block[j] === ')') depth--;
            j++;
          }
          arr.push({ t: 'lit', v: block.slice(i + 1, j - 1) });
          i = j;
        } else {
          let j = i;
          while (j < n && !/[\s\]<(]/.test(block[j])) j++;
          if (j === i) {
            i++;
            continue;
          }
          const num = parseFloat(block.slice(i, j));
          if (!Number.isNaN(num)) arr.push({ t: 'num', v: num });
          i = j;
        }
      }
      if (block[i] === ']') i++;
      tokens.push({ t: 'arr', v: arr });
      continue;
    }
    if (c === '/') {
      let j = i + 1;
      while (j < n && !/[\s/<>()[\]]/.test(block[j])) j++;
      tokens.push({ t: 'name', v: block.slice(i + 1, j) });
      i = j;
      continue;
    }
    // Number or operator
    let j = i;
    while (j < n && !/[\s/<>()[\]]/.test(block[j])) j++;
    if (j === i) {
      i++;
      continue;
    }
    const word = block.slice(i, j);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ t: 'num', v: parseFloat(word) });
    } else if (word) {
      tokens.push({ t: 'op', v: word });
    }
    i = j;
  }

  let curFont = null;
  let fontSize = 12;
  let tmX = 0;
  let tmY = 0;
  let lineX = 0;
  let lineY = 0;
  let leading = 0;
  let invertY = false;
  const ops = [];
  const fragments = [];

  const pushText = (str) => {
    if (!str) return;
    fragments.push({ str, x: tmX, y: tmY, fontSize, invertY, font: curFont });
  };

  for (const tok of tokens) {
    if (tok.t !== 'op') {
      ops.push(tok);
      continue;
    }
    const op = tok.v;
    if (op === 'Tf' && ops.length >= 2) {
      const sz = ops[ops.length - 1];
      const fn = ops[ops.length - 2];
      if (fn.t === 'name') curFont = pageFonts.get(fn.v) || null;
      if (sz.t === 'num') fontSize = Math.abs(sz.v) || 12;
    } else if (op === 'TL' && ops.length >= 1) {
      leading = ops[ops.length - 1].v || 0;
    } else if (op === 'Tm' && ops.length >= 6) {
      const d = ops[ops.length - 3].v;
      const e = ops[ops.length - 2].v;
      const f = ops[ops.length - 1].v;
      invertY = d < 0;
      tmX = lineX = e;
      tmY = lineY = f;
    } else if ((op === 'Td' || op === 'TD') && ops.length >= 2) {
      const tx = ops[ops.length - 2].v || 0;
      const ty = ops[ops.length - 1].v || 0;
      if (op === 'TD') leading = -ty;
      lineX += tx;
      lineY += ty;
      tmX = lineX;
      tmY = lineY;
    } else if (op === 'T*') {
      lineY -= leading;
      tmX = lineX;
      tmY = lineY;
    } else if (op === 'Tj' && ops.length >= 1) {
      const a = ops[ops.length - 1];
      if (a.t === 'hex') pushText(decodeHexOperand(a.v, curFont));
      else if (a.t === 'lit') pushText(decodeLitOperand(a.v, curFont));
    } else if (op === "'" && ops.length >= 1) {
      lineY -= leading;
      tmX = lineX;
      tmY = lineY;
      const a = ops[ops.length - 1];
      if (a.t === 'hex') pushText(decodeHexOperand(a.v, curFont));
      else if (a.t === 'lit') pushText(decodeLitOperand(a.v, curFont));
    } else if (op === '"' && ops.length >= 3) {
      lineY -= leading;
      tmX = lineX;
      tmY = lineY;
      const a = ops[ops.length - 1];
      if (a.t === 'hex') pushText(decodeHexOperand(a.v, curFont));
      else if (a.t === 'lit') pushText(decodeLitOperand(a.v, curFont));
    } else if (op === 'TJ' && ops.length >= 1) {
      const arr = ops[ops.length - 1];
      if (arr.t === 'arr') {
        let joined = '';
        for (const el of arr.v) {
          if (el.t === 'hex') joined += decodeHexOperand(el.v, curFont);
          else if (el.t === 'lit') joined += decodeLitOperand(el.v, curFont);
          else if (el.t === 'num' && el.v < -180 && !joined.endsWith(' ')) joined += ' ';
        }
        pushText(joined);
      }
    }
    ops.length = 0;
  }

  return fragments;
}

function getPageBox(objects, pageObj) {
  let node = pageObj;
  for (let depth = 0; node && depth < 32; depth++) {
    const m = node.dict.match(
      /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/
    );
    if (m) {
      const [x0, y0, x1, y1] = m.slice(1).map(Number);
      return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    }
    const parent = getRef(node.dict, 'Parent');
    node = parent ? objects.get(parent) : null;
  }
  return null;
}

function extractPageLines(buf, objects, pageObjNum, fontCache) {
  const pageObj = objects.get(pageObjNum);
  if (!pageObj) return [];
  const pageFonts = getFontMapForPage(buf, objects, pageObj, fontCache);

  let contentNums = getRefsArray(pageObj.dict, 'Contents');
  if (contentNums.length === 0) {
    const single = getRef(pageObj.dict, 'Contents');
    if (single) contentNums = [single];
  }
  if (contentNums.length === 0) return [];

  let streamText = '';
  for (const cn of contentNums) {
    const d = getStreamData(buf, objects.get(cn));
    if (d) streamText += '\n' + d.toString('latin1');
  }

  const fragments = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  let m;
  while ((m = btRe.exec(streamText)) !== null) {
    const f = parseBtBlock(m[1], pageFonts);
    for (const frag of f) fragments.push(frag);
  }
  if (fragments.length === 0) return [];

  // Some PDFs invert the Y axis (e.g. text matrices such as `1 0 0 -1 x y Tm`),
  // so Y increases downward. Detect the majority orientation per page.
  const invertedCount = fragments.filter((f) => f.invertY).length;
  const isInverted = invertedCount >= fragments.length / 2;

  // Group into lines by Y proximity
  const yTol = 4;
  fragments.sort((a, b) => {
    if (Math.abs(a.y - b.y) > yTol) return isInverted ? a.y - b.y : b.y - a.y;
    return a.x - b.x;
  });

  const lines = [];
  let cur = null;
  for (const frag of fragments) {
    if (!cur || Math.abs(frag.y - cur.y) > yTol) {
      if (cur) lines.push(cur);
      cur = { y: frag.y, x: frag.x, fontSize: frag.fontSize, isInverted, parts: [frag] };
    } else {
      cur.parts.push(frag);
      if (frag.x < cur.x) cur.x = frag.x;
      if (frag.fontSize > cur.fontSize) cur.fontSize = frag.fontSize;
    }
  }
  if (cur) lines.push(cur);

  // Orientation-aware "top of page" band (top 15% of the page height), based on
  // the page's MediaBox (or, failing that, the extent of its text).
  const box = getPageBox(objects, pageObj);
  const ys = fragments.map((f) => f.y);
  const lo = box ? box[1] : Math.min(...ys);
  const hi = box ? box[3] : Math.max(...ys);
  const band = Math.max(0, hi - lo) * 0.15;
  const inTopBand = (y) => (isInverted ? y <= lo + band : y >= hi - band);

  // Build text per line
  const result = [];
  for (const ln of lines) {
    ln.parts.sort((a, b) => a.x - b.x);
    let txt = '';
    for (let i = 0; i < ln.parts.length; i++) {
      txt += ln.parts[i].str;
    }
    const clean = txt
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\ufb01/g, 'fi')
      .replace(/\ufb02/g, 'fl')
      .replace(/\ufb00/g, 'ff')
      .replace(/\ufb03/g, 'ffi')
      .replace(/\ufb04/g, 'ffl')
      .trim();
    if (!clean) continue;
    // Skip lone running page numbers
    if (/^\d{1,4}$/.test(clean) && result.length === 0 && inTopBand(ln.y)) continue;
    result.push({ text: clean, y: ln.y, x: ln.x, fontSize: ln.fontSize, isInverted: ln.isInverted });
  }

  // Strip trailing lone page number if it's the very last line
  if (result.length > 1 && /^\d{1,4}$/.test(result[result.length - 1].text)) {
    result.pop();
  }
  // Strip repeated running header if first line matches a book/author/section label
  if (
    result.length > 1 &&
    HEADER_RE.test(result[0].text) &&
    result[0].fontSize <= EXTRACTION.maxHeaderFontSize
  ) {
    result.shift();
  }

  return result;
}

function linesToParagraphs(pageLinesList) {
  const leftXs = [];
  const lineGaps = [];
  const fontSizes = [];
  for (const lines of pageLinesList) {
    for (let i = 0; i < lines.length; i++) {
      leftXs.push(lines[i].x);
      fontSizes.push(lines[i].fontSize);
      if (i > 0) {
        const gap = Math.abs(lines[i].y - lines[i - 1].y);
        if (gap > 8 && gap < 80) lineGaps.push(gap);
      }
    }
  }
  const median = (arr, def) => {
    if (arr.length === 0) return def;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const sortedXs = [...leftXs].sort((a, b) => a - b);
  const baseLeftX = sortedXs.length > 0 ? sortedXs[Math.floor(sortedXs.length * 0.2)] : 50;
  const typicalGap = median(lineGaps, 25);
  const typicalFont = median(fontSizes, 20);

  const paragraphs = [];
  let curPara = '';

  const flush = () => {
    const t = curPara.replace(/\s+/g, ' ').trim();
    if (t) paragraphs.push(t);
    curPara = '';
  };

  for (const lines of pageLinesList) {
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const text = ln.text;

      // Scene breaks
      if (/^(\*\s*\*\s*\*|✦+|•\s*•\s*•|-{3,}|—{2,}|~{3,})$/.test(text)) {
        flush();
        paragraphs.push('***');
        continue;
      }

      const prevLine = i > 0 ? lines[i - 1] : null;
      const gap = prevLine ? Math.abs(ln.y - prevLine.y) : 0;
      const isNewGap = prevLine && gap > typicalGap * 1.45;
      const isIndented = ln.x > baseLeftX + Math.max(10, typicalFont * 0.65);
      const isHeading = ln.fontSize > typicalFont * 1.25 && text.length < 90;

      if (!curPara) {
        curPara = text;
        continue;
      }

      if (isHeading || isNewGap) {
        flush();
        curPara = text;
        continue;
      }

      if (isIndented && /[.!?…”’"'\]:—]$/.test(curPara)) {
        flush();
        curPara = text;
        continue;
      }

      if (/[\p{L}\p{N}]-$/u.test(curPara) && /^\p{Ll}/u.test(text)) {
        curPara = curPara.slice(0, -1) + text;
      } else {
        curPara += ' ' + text;
      }
    }
  }
  flush();
  return paragraphs;
}

function splitLongParagraphs(paragraphs, maxWords) {
  const totalWords = countWords(paragraphs.join('\n\n'));
  if (totalWords <= maxWords) return [paragraphs];

  const numParts = Math.ceil(totalWords / maxWords);
  const targetPerPart = Math.ceil(totalWords / numParts);
  const parts = [];
  let current = [];
  let currentWords = 0;

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    const pw = countWords(p);
    const remainingParts = numParts - parts.length;
    if (
      remainingParts > 1 &&
      currentWords >= targetPerPart * 0.85 &&
      (p === '***' || currentWords + pw > targetPerPart * 1.05)
    ) {
      parts.push(current);
      current = [];
      currentWords = 0;
    }
    current.push(p);
    currentWords += pw;
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

function main() {
  const t0 = Date.now();
  if (!fs.existsSync(PDF_FILE)) {
    console.error(`Input PDF not found: ${PDF_FILE}\nSet "inputPdf" in config.json or pass --input-pdf <path>.`);
    process.exit(1);
  }
  if (fs.existsSync(SOURCE_DIR) && fs.readdirSync(SOURCE_DIR).length > 0) {
    if (!flags.clean) {
      console.error(
        `Source directory is not empty: ${SOURCE_DIR}\nRe-running extraction would overwrite it. Pass --clean to delete it first.`
      );
      process.exit(1);
    }
    fs.rmSync(SOURCE_DIR, { recursive: true, force: true });
    console.log(`Cleaned source directory: ${SOURCE_DIR}`);
  }
  console.log('Reading PDF (pure Node.js):', PDF_FILE);
  const buf = fs.readFileSync(PDF_FILE);
  const objects = indexPdfObjects(buf);
  console.log(`Total PDF objects: ${objects.size}`);

  const catalog = findCatalog(objects);
  const pagesRootNum = getRef(catalog.dict, 'Pages');
  const pageOrder = collectPages(objects, pagesRootNum);
  const pageObjToIdx = new Map();
  pageOrder.forEach((objNum, idx) => pageObjToIdx.set(objNum, idx));
  console.log(`Total pages: ${pageOrder.length}`);

  const flat = collectOutline(objects, catalog, pageObjToIdx);
  console.log(`Total bookmarks: ${flat.length}`);

  const stopItem = STOP_TITLE_RE ? flat.find((it) => STOP_TITLE_RE.test(it.title)) : null;
  const maxContentPage =
    stopItem && stopItem.pageIndex !== null ? stopItem.pageIndex : pageOrder.length;
  console.log(`Content end page (exclusive, 0-based): ${maxContentPage}`);

  const entries = flat
    .filter((it) => it.pageIndex !== null && it.pageIndex < maxContentPage)
    .filter((it) => !SKIP_TITLES.some((re) => re.test(it.title)))
    .sort((a, b) => a.pageIndex - b.pageIndex);

  const deduped = [];
  for (const e of entries) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.pageIndex === e.pageIndex && prev.title === e.title) continue;
    deduped.push(e);
  }

  let curBook = null;
  const rawSections = [];

  for (let i = 0; i < deduped.length; i++) {
    const e = deduped[i];
    const nextPage = i + 1 < deduped.length ? deduped[i + 1].pageIndex : maxContentPage;
    const bookHit = BOOK_MAP.find((b) => b.match.test(e.title));

    if (bookHit) {
      curBook = bookHit;
      if (nextPage > e.pageIndex) {
        rawSections.push({
          book: curBook.key,
          bookTitle: curBook.title,
          title: e.title,
          startPage: e.pageIndex,
          endPage: nextPage - 1,
          isBookRoot: true,
        });
      }
      continue;
    }

    if (!curBook) continue;
    const endPage = Math.max(e.pageIndex, nextPage - 1);
    rawSections.push({
      book: curBook.key,
      bookTitle: curBook.title,
      title: e.title,
      startPage: e.pageIndex,
      endPage,
      isBookRoot: false,
    });
  }

  fs.mkdirSync(SOURCE_DIR, { recursive: true });

  const fontCache = new Map();
  const pageLinesCache = new Map();
  const getLines = (pIdx) => {
    if (pageLinesCache.has(pIdx)) return pageLinesCache.get(pIdx);
    const lines = extractPageLines(buf, objects, pageOrder[pIdx], fontCache);
    pageLinesCache.set(pIdx, lines);
    return lines;
  };

  const manifestSections = [];
  const bookCounters = new Map();
  let totalWords = 0;

  for (const sec of rawSections) {
    const pageLinesList = [];
    for (let p = sec.startPage; p <= sec.endPage; p++) {
      pageLinesList.push(getLines(p));
    }

    const paragraphs = linesToParagraphs(pageLinesList);
    const secWordCount = countWords(paragraphs.join('\n\n'));

    if (secWordCount < EXTRACTION.minRootSectionWords && sec.isBookRoot) {
      console.log(`  [skipped - title only] ${sec.book} / ${sec.title} (${secWordCount} words)`);
      continue;
    }
    if (secWordCount === 0) {
      console.log(`  [skipped - empty] ${sec.book} / ${sec.title}`);
      continue;
    }

    const parts = splitLongParagraphs(paragraphs, MAX_WORDS_PER_PART);
    const dir = path.join(SOURCE_DIR, sec.book);
    fs.mkdirSync(dir, { recursive: true });

    const nextIdx = (bookCounters.get(sec.book) || 0) + 1;
    bookCounters.set(sec.book, nextIdx);
    const orderStr = String(nextIdx).padStart(2, '0');
    const baseSlug = slugify(sec.title);

    for (let pi = 0; pi < parts.length; pi++) {
      const partSuffix = parts.length > 1 ? `_part${pi + 1}` : '';
      const partLabel = parts.length > 1 ? ` (Part ${pi + 1}/${parts.length})` : '';
      const fileName = `${orderStr}_${baseSlug}${partSuffix}.txt`;
      const srcAbs = path.join(SOURCE_DIR, sec.book, fileName);
      const tgtAbs = path.join(cfg.abs.translatedDir, sec.book, `${orderStr}_${baseSlug}${partSuffix}.md`);
      const srcRel = toRel(cfg, srcAbs);
      const tgtRel = toRel(cfg, tgtAbs);

      const header =
        pi === 0
          ? `# ${sec.title}\n\n`
          : ''; // continuation parts (part > 1) carry body paragraphs only
      const textOut = header + parts[pi].join('\n\n') + '\n';
      const wCount = countWords(textOut);
      totalWords += wCount;

      fs.writeFileSync(srcAbs, textOut, 'utf8');
      manifestSections.push({
        id: `${sec.book}_${orderStr}_${baseSlug}${partSuffix}`,
        book: sec.book,
        bookTitle: sec.bookTitle,
        order: nextIdx,
        part: pi + 1,
        totalParts: parts.length,
        title: sec.title + partLabel,
        startPage: sec.startPage + 1,
        endPage: sec.endPage + 1,
        wordCount: wCount,
        sourceFile: srcRel,
        targetFile: tgtRel,
        status: 'pending',
      });
    }
  }

  const manifest = {
    sourcePdf: path.basename(PDF_FILE),
    totalPages: pageOrder.length,
    contentEndPage: maxContentPage,
    totalSections: manifestSections.length,
    totalWords,
    generatedAt: new Date().toISOString(),
    sections: manifestSections,
  };

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');

  console.log(`\n=== Extraction complete (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
  console.log(`Total parts: ${manifestSections.length}`);
  console.log(`Total words: ${totalWords.toLocaleString('en-US')}`);

  const summary = new Map();
  for (const s of manifestSections) {
    if (!summary.has(s.book)) summary.set(s.book, { count: 0, words: 0 });
    const x = summary.get(s.book);
    x.count++;
    x.words += s.wordCount;
  }
  for (const [k, v] of summary.entries()) {
    console.log(
      `  ${k.padEnd(36)} ${String(v.count).padStart(3)} parts | ${v.words.toLocaleString('en-US').padStart(8)} words`
    );
  }
}

main();
