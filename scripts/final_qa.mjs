// Final QA over all sections marked "reviewed" + output verification.
//
// Usage: node scripts/final_qa.mjs [--section <groupKey>] [--skip-pdf-check] [--config config.json]
//
// --section <groupKey>  audit one group only (and verify only its PDF)
// --skip-pdf-check      skip the output-PDF verification (for runs using --no-pdf)
//
// Checks: missing files, word-ratio outliers, quote/emphasis balance, heading
// structure, configured terminology deviations (config.qa.termChecks),
// untranslated source-language phrases, generated PDFs and raw-Markdown
// leakage in the assembled HTML.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, loadManifest, fromRel, compilePattern } from './lib/config.mjs';

const { cfg, flags, sectionFilter } = loadConfig();
const manifest = loadManifest(cfg);
const skipPdfCheck = Boolean(flags['skip-pdf-check']);
if (sectionFilter && !manifest.sections.some((s) => s.book === sectionFilter)) {
  console.error(`Group not found in manifest: ${sectionFilter}`);
  process.exit(1);
}
const reviewed = manifest.sections.filter(
  (s) => s.status === 'reviewed' && (!sectionFilter || s.book === sectionFilter)
);

function countWords(text) {
  const cleaned = text.replace(/[#>*_`|~-]+/g, ' ').trim();
  return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
}

const problems = [];
const engHits = [];
const ratioOutliers = [];
const termHits = [];

const termChecks = [
  ...(cfg.qa.checkTypography !== false
    ? [
        { label: 'ASCII ellipsis', re: /\.\.\./g },
        { label: 'en-dash', re: /–/g },
      ]
    : []),
  ...cfg.qa.termChecks.map((c) => ({ label: c.label || c.pattern, re: compilePattern(c, 'g') })),
];

const stop = cfg.qa.sourceStopwords;
const engSentenceRe = stop.length
  ? new RegExp(`\\b(${stop.join('|')})\\s+[\\p{L}’']+\\s+(${stop.join('|')})\\b`, 'giu')
  : null;
const unspacedEmRe = /([\p{L}\p{N}’”])—([\p{L}\p{N}‘“])/gu;

for (const sec of reviewed) {
  const fp = fromRel(cfg, sec.targetFile);
  if (!fs.existsSync(fp)) {
    problems.push(`MISSING FILE: ${sec.targetFile}`);
    continue;
  }
  const t = fs.readFileSync(fp, 'utf8');
  const w = countWords(t);
  const ratio = sec.wordCount > 0 ? w / sec.wordCount : 1;

  if (ratio < cfg.qa.sectionRatioMin || (sec.wordCount > cfg.qa.sectionRatioMaxMinWords && ratio > cfg.qa.sectionRatioMax)) {
    ratioOutliers.push(`${sec.id}: ${w}/${sec.wordCount} (${(ratio * 100).toFixed(1)}%)`);
  }

  const straightD = (t.match(/"/g) || []).length;
  const straightS = (t.match(/'/g) || []).length;
  const openQ = (t.match(/“/g) || []).length;
  const closeQ = (t.match(/”/g) || []).length;
  const stars = (t.replace(/^\*{3}\s*$/gm, '').match(/\*/g) || []).length;
  const unspacedEm = (t.match(unspacedEmRe) || []).length;

  const p = [];
  if (cfg.qa.checkStraightQuotes && straightD > 0) p.push(`straight"=${straightD}`);
  if (cfg.qa.checkStraightQuotes && straightS > 0) p.push(`straight'=${straightS}`);
  if (cfg.qa.checkCurlyQuotes && openQ !== closeQ) p.push(`curly-quotes=${openQ}/${closeQ}`);
  if (stars % 2 !== 0) p.push(`odd-asterisks=${stars}`);
  if (cfg.qa.checkTypography !== false && unspacedEm > 0) p.push(`unspaced-dash=${unspacedEm}`);

  const hasHeading = /^#{1,2}\s+/m.test(t);
  if (sec.part === 1 && !hasHeading) p.push('missing-heading');
  if (sec.part > 1 && hasHeading) p.push('heading-in-continuation');

  if (p.length > 0) problems.push(`${sec.targetFile}: ${p.join(', ')}`);

  for (const { label, re } of termChecks) {
    const m = t.match(re);
    if (m && m.length > 0) termHits.push(`${sec.targetFile}: ${label}(${m.length})`);
  }

  if (engSentenceRe) {
    const engM = t.match(engSentenceRe);
    if (engM && engM.length > 0) engHits.push(`${sec.targetFile}: ${engM.join(' | ')}`);
  }
}

const list = (arr) => (arr.length ? '\n' + arr.map((x) => '  - ' + x).join('\n') : '');
const pct = (x) => (x * 100).toFixed(0);

console.log(`=== Final Quality Audit: ${cfg.bookTitle} ===`);
console.log(`Sections audited: ${reviewed.length}`);
console.log(`Formatting / quote / heading issues: ${problems.length}${list(problems)}`);
console.log(
  `Word-ratio outliers (< ${pct(cfg.qa.sectionRatioMin)}% or > ${pct(cfg.qa.sectionRatioMax)}%): ${ratioOutliers.length}${list(ratioOutliers)}`
);
console.log(`Terminology / typography deviations: ${termHits.length}${list(termHits)}`);
console.log(`Possible untranslated source phrases: ${engHits.length}${list(engHits)}`);

// ---------------------------------------------------------------------------
// Output verification
// ---------------------------------------------------------------------------
console.log(`\n=== Output PDF Verification ===`);
const groupKeys = [...new Set(manifest.sections.map((s) => s.book))];
const pdfKeys = sectionFilter ? [sectionFilter] : [...groupKeys, cfg.assembly.fullBookSlug];
const pdfs = pdfKeys.map((k) => `${k}.pdf`);
if (skipPdfCheck) console.log('  Skipped (--skip-pdf-check).');
for (const pf of skipPdfCheck ? [] : pdfs) {
  const p = path.join(cfg.abs.outputDir, pf);
  if (!fs.existsSync(p)) {
    console.log(`  MISSING: ${pf}`);
    continue;
  }
  const buf = fs.readFileSync(p);
  const header = buf.subarray(0, 5).toString('latin1');
  const latin = buf.toString('latin1');
  const pages = (latin.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  console.log(
    `  ${pf.padEnd(36)} ${(buf.length / 1024).toFixed(1).padStart(8)} KB | Header: ${header} | Pages: ${pages}`
  );
}

console.log(`\n=== Raw Markdown Leakage in HTML ===`);
const htmlPath = path.join(cfg.abs.outputDir, `${cfg.assembly.fullBookSlug}.html`);
let leakage = 0;
if (!fs.existsSync(htmlPath)) {
  console.log(`  MISSING: ${path.basename(htmlPath)} (run "npm run assemble" first)`);
} else {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const body = html.slice(Math.max(0, html.indexOf('<main>')));
  const rawBold = (body.match(/\*\*/g) || []).length;
  const rawStars3 = (body.match(/\*\*\*/g) || []).length;
  const rawH = (body.match(/<p>\s*#{1,3}\s+/g) || []).length;
  const rawSingleStar = (body.match(/\*[\p{L}]/gu) || []).length;
  leakage = rawBold + rawStars3 + rawH + rawSingleStar;
  console.log(`  Leftover **: ${rawBold} | ***: ${rawStars3} | <p>#: ${rawH} | Possible raw *italic*: ${rawSingleStar}`);
  if (rawSingleStar > 0) {
    const samples = [...body.matchAll(/.{0,25}\*\p{L}.{0,25}/gu)].slice(0, 10).map((m) => m[0]);
    console.log('  Samples:\n' + samples.map((s) => '    ' + s).join('\n'));
  }
}

const failed = problems.length + ratioOutliers.length + termHits.length + leakage;
process.exitCode = failed > 0 ? 2 : 0;
