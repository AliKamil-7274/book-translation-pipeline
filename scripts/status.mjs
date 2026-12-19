// Progress dashboard: translated / reviewed counts, word totals and
// suspiciously short translations, grouped by manifest group.
//
// Usage: node scripts/status.mjs [groupKey | --section groupKey] [--verbose]

import fs from 'node:fs';
import { loadConfig, loadManifest, fromRel } from './lib/config.mjs';

const { cfg, positional, flags, sectionFilter } = loadConfig();
const bookArg = sectionFilter || positional[0] || null;
const verbose = Boolean(flags.verbose);
const LOW_RATIO = cfg.qa.lowRatio;
const fmt = (n) => n.toLocaleString('en-US');

function countWords(text) {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|~-]+/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

const manifest = loadManifest(cfg);
if (bookArg && !manifest.sections.some((s) => s.book === bookArg)) {
  console.error(`Group not found in manifest: ${bookArg}`);
  process.exit(1);
}

const byBook = new Map();
let totalSections = 0;
let totalDone = 0;
let totalReviewed = 0;
let totalSrcWords = 0;
let totalTrWords = 0;
const warnings = [];

for (const sec of manifest.sections) {
  if (bookArg && sec.book !== bookArg) continue;
  totalSections++;
  totalSrcWords += sec.wordCount || 0;

  if (!byBook.has(sec.book)) {
    byBook.set(sec.book, {
      title: sec.bookTitle,
      total: 0,
      translated: 0,
      reviewed: 0,
      srcWords: 0,
      trWords: 0,
      missing: [],
      lowRatio: [],
    });
  }
  const b = byBook.get(sec.book);
  b.total++;
  b.srcWords += sec.wordCount || 0;

  const targetAbs = fromRel(cfg, sec.targetFile);
  if (fs.existsSync(targetAbs)) {
    const trText = fs.readFileSync(targetAbs, 'utf8');
    const trWords = countWords(trText);
    b.trWords += trWords;
    totalTrWords += trWords;
    b.translated++;
    totalDone++;
    if (sec.status === 'reviewed') {
      b.reviewed++;
      totalReviewed++;
    }

    const ratio = sec.wordCount > 0 ? trWords / sec.wordCount : 1;
    if (sec.wordCount >= 100 && ratio < LOW_RATIO) {
      const msg = `${sec.id} (${sec.targetFile}): ratio ${(ratio * 100).toFixed(1)}% (${trWords}/${sec.wordCount} words)`;
      b.lowRatio.push(msg);
      warnings.push(msg);
    }
    if (verbose) {
      console.log(
        `  [${String(sec.status || 'pending').padEnd(10)}] ${sec.id.padEnd(42)} ${String(trWords).padStart(6)} / ${String(sec.wordCount).padStart(6)} (${(ratio * 100).toFixed(1)}%)`
      );
    }
  } else {
    b.missing.push(sec.id);
  }
}

console.log(`\n=== ${cfg.bookTitle} — Translation Status (${cfg.targetLanguageName}) ===\n`);
for (const [bookKey, b] of byBook.entries()) {
  const pct = b.total > 0 ? ((b.translated / b.total) * 100).toFixed(1) : '0.0';
  const ratio = b.srcWords > 0 && b.trWords > 0 ? ((b.trWords / b.srcWords) * 100).toFixed(1) + '%' : '-';
  console.log(
    `${bookKey.padEnd(36)} ${String(b.translated).padStart(3)}/${String(b.total).padEnd(3)} (${pct.padStart(5)}%) | Reviewed: ${String(b.reviewed).padStart(3)} | Words: ${fmt(b.trWords)}/${fmt(b.srcWords)} (${ratio})`
  );
  if (b.lowRatio.length > 0) {
    console.log(`   ! Low ratio (${b.lowRatio.length}): ${b.lowRatio.join('; ')}`);
  }
}

console.log('\n------------------------------------------------------------------------');
const totalPct = totalSections > 0 ? ((totalDone / totalSections) * 100).toFixed(1) : '0.0';
console.log(
  `TOTAL: ${totalDone}/${totalSections} sections (${totalPct}%) translated | ${totalReviewed} reviewed | ${fmt(totalTrWords)} / ${fmt(totalSrcWords)} words`
);
if (warnings.length > 0) {
  console.log(`\n! Possible omissions (< ${(LOW_RATIO * 100).toFixed(0)}% word ratio): ${warnings.length} section(s)`);
} else if (totalDone > 0) {
  console.log(`\nOK: every translated section meets the word-ratio threshold (>= ${(LOW_RATIO * 100).toFixed(0)}%).`);
}
console.log('');
