// Shared configuration + CLI argument loader used by every script.
//
// Precedence (highest first): CLI flags > config file > built-in defaults.
// The config file is `config.json` in the current working directory unless
// `--config <path>` is given. All relative paths are resolved against the
// directory that contains the config file (or the CWD when there is none).

import fs from 'node:fs';
import path from 'node:path';

const BOOLEAN_FLAGS = new Set(['no-pdf', 'verbose', 'help', 'dry-run', 'clean', 'skip-pdf-check']);

// Flags that always need a value; a bare `--flag` is a usage error.
const VALUE_FLAGS = ['config', 'section', 'input-pdf', 'source-dir', 'translated-dir', 'output-dir', 'manifest', 'glossary', 'target-language', 'book-title', 'max-words'];

export const DEFAULTS = {
  bookTitle: 'Untitled Book',
  bookSubtitle: '',
  author: '',
  series: '',
  targetLanguage: 'en',
  targetLanguageName: 'English',
  inputPdf: 'input/book.pdf',
  sourceDir: 'source',
  translatedDir: 'translated',
  outputDir: 'output',
  manifestPath: 'manifest.json',
  glossaryPath: 'docs/STYLE_GUIDE_AND_GLOSSARY.md',
  maxWordsPerPart: 5500,
  extraction: {
    groups: [],
    skipTitles: [],
    stopTitlePattern: '',
    runningHeaderPatterns: [],
    minRootSectionWords: 15,
    maxHeaderFontSize: 18,
  },
  qa: {
    lowRatio: 0.65,
    sectionRatioMin: 0.68,
    sectionRatioMax: 1.2,
    sectionRatioMaxMinWords: 200,
    checkCurlyQuotes: true,
    checkStraightQuotes: true,
    checkTypography: true,
    sourceStopwords: ['the', 'and', 'with', 'that', 'from', 'were', 'have', 'this', 'which', 'their'],
    autoFixes: [],
    termChecks: [],
  },
  assembly: {
    fullBookSlug: 'full_book',
    tocTitle: 'Contents',
    coverNote: '',
    partSubtitle: '',
    pageSize: 'A5',
    browserPath: '',
  },
};

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      if (BOOLEAN_FLAGS.has(key) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = argv[++i];
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function deepMerge(base, extra) {
  if (extra === null) return base;
  if (Array.isArray(base) || Array.isArray(extra)) return extra === undefined ? base : extra;
  if (base && typeof base === 'object' && extra && typeof extra === 'object') {
    const out = { ...base };
    for (const k of Object.keys(extra)) out[k] = deepMerge(base[k], extra[k]);
    return out;
  }
  return extra === undefined ? base : extra;
}

const FLAG_TO_KEY = {
  'input-pdf': 'inputPdf',
  'source-dir': 'sourceDir',
  'translated-dir': 'translatedDir',
  'output-dir': 'outputDir',
  manifest: 'manifestPath',
  glossary: 'glossaryPath',
  'target-language': 'targetLanguage',
  'book-title': 'bookTitle',
  'max-words': 'maxWordsPerPart',
};

export function loadConfig(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv);
  for (const name of VALUE_FLAGS) {
    if (flags[name] === true) {
      console.error(`Flag --${name} requires a value.`);
      process.exit(1);
    }
  }
  const configPath = path.resolve(flags.config || 'config.json');
  let fileCfg = {};
  let configFound = false;
  if (fs.existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      configFound = true;
    } catch (err) {
      console.error(`Invalid JSON in ${configPath}: ${err.message}`);
      process.exit(1);
    }
  } else if (flags.config) {
    console.error(`Config file not found: ${configPath}`);
    process.exit(1);
  }

  const cfg = deepMerge(DEFAULTS, fileCfg);
  for (const [flag, key] of Object.entries(FLAG_TO_KEY)) {
    if (flags[flag] !== undefined && flags[flag] !== true) {
      cfg[key] = key === 'maxWordsPerPart' ? Number(flags[flag]) : flags[flag];
    }
  }
  cfg.maxWordsPerPart = Number(cfg.maxWordsPerPart);
  if (!Number.isFinite(cfg.maxWordsPerPart) || cfg.maxWordsPerPart < 1) {
    console.error(`Invalid maxWordsPerPart / --max-words: ${cfg.maxWordsPerPart}`);
    process.exit(1);
  }

  const root = configFound ? path.dirname(configPath) : process.cwd();
  cfg.root = root;
  cfg.configFound = configFound;
  cfg.abs = {
    inputPdf: path.resolve(root, cfg.inputPdf),
    sourceDir: path.resolve(root, cfg.sourceDir),
    translatedDir: path.resolve(root, cfg.translatedDir),
    outputDir: path.resolve(root, cfg.outputDir),
    manifestPath: path.resolve(root, cfg.manifestPath),
    glossaryPath: path.resolve(root, cfg.glossaryPath),
  };

  const sectionFilter = flags.section || null;
  return { cfg, positional, flags, sectionFilter };
}

/** Path relative to the project root, always with forward slashes (portable manifests). */
export function toRel(cfg, absPath) {
  return path.relative(cfg.root, absPath).split(path.sep).join('/');
}

/** Resolve a manifest-stored (relative) path against the project root. */
export function fromRel(cfg, relPath) {
  return path.resolve(cfg.root, relPath);
}

export function loadManifest(cfg) {
  if (!fs.existsSync(cfg.abs.manifestPath)) {
    console.error(`Manifest not found: ${cfg.abs.manifestPath}\nRun "npm run extract" first.`);
    process.exit(1);
  }
  try {
    return JSON.parse(fs.readFileSync(cfg.abs.manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`Invalid manifest JSON in ${cfg.abs.manifestPath}: ${err.message}`);
    process.exit(1);
  }
}

export function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Compile `{ pattern, flags }` entries (or bare strings) from config into RegExp objects. */
export function compilePattern(entry, defaultFlags = 'g') {
  if (typeof entry === 'string') return new RegExp(entry, defaultFlags);
  return new RegExp(entry.pattern, entry.flags ?? defaultFlags);
}

export function countWords(text) {
  const cleaned = text.trim();
  return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
}
