// Update the lifecycle status of manifest sections.
//
// Usage: node scripts/mark_status.mjs <pending|translated|reviewed> <id | book:<groupKey>> [...]
//        node scripts/mark_status.mjs reviewed --section <groupKey>
//
// Exits with code 1 when no section matches the given arguments; unmatched
// IDs / group keys are always reported.

import fs from 'node:fs';
import { loadConfig, loadManifest, fromRel } from './lib/config.mjs';

const { cfg, positional, sectionFilter } = loadConfig();
const [newStatus, ...rawIds] = positional;
const ids = [...rawIds];
if (sectionFilter) ids.push(`book:${sectionFilter}`);

if (!newStatus || !['pending', 'translated', 'reviewed'].includes(newStatus) || ids.length === 0) {
  console.error('Usage: node scripts/mark_status.mjs <pending|translated|reviewed> <id|book:groupKey> [...]');
  console.error('       node scripts/mark_status.mjs <status> --section <groupKey>');
  process.exit(1);
}

const manifest = loadManifest(cfg);
const matchesArg = (sec, arg) => (arg.startsWith('book:') ? sec.book === arg.slice(5) : sec.id === arg);

const unmatched = ids.filter((arg) => !manifest.sections.some((sec) => matchesArg(sec, arg)));
for (const arg of unmatched) {
  console.error(
    arg.startsWith('book:') ? `No such group key: ${arg.slice(5)}` : `No such section ID: ${arg}`
  );
}

let matched = 0;
let changed = 0;
let skipped = 0;

for (const sec of manifest.sections) {
  if (!ids.some((arg) => matchesArg(sec, arg))) continue;
  matched++;
  if (sec.status === newStatus) continue;
  if (newStatus !== 'pending' && !fs.existsSync(fromRel(cfg, sec.targetFile))) {
    console.warn(`Skipped (file missing): ${sec.targetFile}`);
    skipped++;
    continue;
  }
  sec.status = newStatus;
  changed++;
}

if (matched === 0) {
  console.error('No sections matched the provided arguments; manifest left unchanged.');
  process.exit(1);
}

if (changed > 0) fs.writeFileSync(cfg.abs.manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
console.log(
  `${changed} section(s) marked as "${newStatus}" (${matched} matched, ${skipped} skipped, ${unmatched.length} unmatched argument(s)).`
);
