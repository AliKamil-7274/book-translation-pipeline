// Section-level QA + automatic typography/terminology fixes.
//
// Usage: node scripts/qa_section.mjs <groupKey> [--dry-run]
//        node scripts/qa_section.mjs --section <groupKey> [--dry-run]
//
// 1. Applies built-in typography fixes (ASCII ellipsis -> …, en-dash -> em-dash,
//    unspaced em-dash -> spaced) when config.qa.checkTypography is true (the
//    default), plus every rule in config.qa.autoFixes (use these to enforce
//    glossary spellings).
// 2. Reports remaining formatting issues (straight quotes, unbalanced curly
//    quotes, odd emphasis markers).
//
// Files live in <translatedDir>/<groupKey>/*.md.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, compilePattern } from './lib/config.mjs';

const { cfg, positional, flags, sectionFilter } = loadConfig();
const section = sectionFilter || positional[0];
const dryRun = Boolean(flags['dry-run']);

if (!section) {
  console.error('Usage: node scripts/qa_section.mjs <groupKey> [--dry-run]');
  process.exit(1);
}

const dir = path.join(cfg.abs.translatedDir, section);
if (!fs.existsSync(dir)) {
  console.error(`Directory not found: ${dir}`);
  process.exit(1);
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();

const typography = cfg.qa.checkTypography !== false;
const autoFixes = [
  ...(typography
    ? [
        { name: 'ASCII ellipsis', re: /\.\.\./g, rep: '…' },
        { name: 'en-dash', re: /–/g, rep: '—' },
      ]
    : []),
  ...cfg.qa.autoFixes.map((f) => ({
    name: f.name || f.pattern,
    re: compilePattern(f, 'g'),
    rep: f.replacement ?? '',
  })),
];

const unspacedEmRe = /([\p{L}\p{N}’”])—([\p{L}\p{N}‘“])/gu;

let totalFixes = 0;
const issues = [];
const fixLog = [];

for (const f of files) {
  const fp = path.join(dir, f);
  let t = fs.readFileSync(fp, 'utf8');
  const orig = t;
  const localFixes = [];

  for (const fix of autoFixes) {
    const matches = t.match(fix.re);
    if (matches && matches.length > 0) {
      t = t.replace(fix.re, fix.rep);
      localFixes.push(`${fix.name}(${matches.length})`);
    }
  }

  // Unspaced em-dash inside prose (triple-dash horizontal rules are untouched)
  const emCount = typography ? (t.match(unspacedEmRe) || []).length : 0;
  if (emCount > 0) {
    t = t.replace(unspacedEmRe, '$1 — $2').replace(unspacedEmRe, '$1 — $2');
    localFixes.push(`dash-spacing(${emCount})`);
  }

  if (t !== orig) {
    if (!dryRun) fs.writeFileSync(fp, t, 'utf8');
    totalFixes++;
    fixLog.push(`  ${f}: ${localFixes.join(', ')}`);
  }

  // Quality checks
  const straightD = (t.match(/"/g) || []).length;
  const straightS = (t.match(/'/g) || []).length;
  const openQ = (t.match(/“/g) || []).length;
  const closeQ = (t.match(/”/g) || []).length;
  const stars = (t.replace(/^\*{3}\s*$/gm, '').match(/\*/g) || []).length;
  const problems = [];
  if (cfg.qa.checkStraightQuotes && straightD > 0) problems.push(`straight "=${straightD}`);
  if (cfg.qa.checkStraightQuotes && straightS > 0) problems.push(`straight '=${straightS}`);
  if (cfg.qa.checkCurlyQuotes && openQ !== closeQ) problems.push(`curly-quotes=${openQ}/${closeQ}`);
  if (stars % 2 !== 0) problems.push(`odd-asterisks=${stars}`);
  if (problems.length > 0) issues.push(`  ${f}: ${problems.join(', ')}`);
}

console.log(`Section: ${section}${dryRun ? ' (dry run — no files written)' : ''}`);
console.log(`Files checked: ${files.length}`);
if (files.length === 0) console.warn(`Warning: no .md files found in ${dir}`);
console.log(`Files ${dryRun ? 'that would be ' : ''}auto-fixed: ${totalFixes}`);
if (fixLog.length > 0) console.log(fixLog.join('\n'));
console.log(`\nRemaining issues: ${issues.length > 0 ? '\n' + issues.join('\n') : 'NONE (all clean)'}`);
process.exitCode = issues.length > 0 ? 2 : 0;
