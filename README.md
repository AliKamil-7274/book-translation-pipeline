# Long-Form Book Translation & QA Pipeline

A dependency-free Node.js toolkit for translating **book-length** texts with LLM agents or human translators while keeping terminology consistent, progress traceable and quality measurable — from PDF extraction through to Markdown / HTML / PDF assembly.

> **Legal disclaimer.** This repository provides **only technical automation infrastructure**. It contains no book text, no translations of copyrighted works and no title-specific data. You must supply your own **licensed or public-domain** source texts, and you are solely responsible for complying with copyright law and the licence terms of anything you process with it.

---

## The Problem

Translating a full-length book with a language model (or a team) fails in predictable ways:

| Problem | Consequence |
| --- | --- |
| **Context / token limits** — a book is far larger than any single context window | The text must be cut into pieces, and each piece loses the surrounding context |
| **Terminology drift** — the same name or concept is rendered differently in chapter 3 and chapter 30 | Inconsistent, unprofessional output |
| **Silent omissions** — models summarise or skip passages | Missing content that nobody notices |
| **No progress tracking** — hundreds of parts across many sessions | Duplicate work, lost state |
| **Formatting decay** — quotes, dashes, emphasis and headings vary between parts | Painful manual clean-up at the end |

This pipeline addresses each of them with deterministic, scriptable steps: bounded chunk sizes, a shared glossary and style guide that travels with every chunk, a manifest that records the state of every part, and automated QA gates before assembly.

## Pipeline Architecture

```mermaid
flowchart LR
    A[PDF Extraction] --> B[Chunking]
    B --> C[Manifest Tracking]
    C --> D[Glossary-Guided Translation]
    D --> E[QA]
    E --> F[MD / HTML / PDF Assembly]
    G[(Style Guide + Glossary)] --> D
    G --> E
    E -- fixes --> D
```

1. **PDF Extraction** (`extract_pdf.mjs`) — a pure-Node PDF parser reads the document outline (bookmarks), page content streams and font `ToUnicode` maps, reconstructs lines and paragraphs, strips running headers and page numbers, and detects scene breaks.
2. **Chunking** — each outline section is split at paragraph / scene-break boundaries into parts of at most `maxWordsPerPart` words, so every part fits comfortably in a model's context together with the glossary.
3. **Manifest Tracking** — `manifest.json` records every part (id, group, pages, word count, source/target paths) and its status: `pending` → `translated` → `reviewed`.
4. **Glossary-Guided Translation** — translators (human or LLM) receive a source part plus the style guide / glossary and write the result to the part's `targetFile`.
5. **QA** — `qa_section.mjs` auto-fixes typography and enforced spellings per section and flags remaining issues; `final_qa.mjs` audits every reviewed part (word ratio, quotes, headings, forbidden terms, untranslated phrases) and verifies outputs; `status.mjs` shows progress and suspiciously short translations.
6. **Assembly** — `assemble_book.mjs` merges parts into per-group and full-book Markdown, a styled HTML document with a table of contents, and a PDF (via a headless Chromium-based browser).

## Directory Tree

```text
book-translation-pipeline/
├── README.md
├── LICENSE
├── package.json
├── config.example.json          # copy to config.json (git-ignored)
├── .gitignore
├── docs/
│   └── STYLE_GUIDE_AND_GLOSSARY.template.md
├── examples/
│   └── manifest.example.json    # manifest schema with anonymised sample data
└── scripts/
    ├── lib/
    │   └── config.mjs           # shared config + CLI argument loader
    ├── extract_pdf.mjs          # PDF -> source parts + manifest
    ├── status.mjs               # progress dashboard
    ├── mark_status.mjs          # update part status
    ├── qa_section.mjs           # per-section QA + auto-fixes
    ├── final_qa.mjs             # whole-book audit
    └── assemble_book.mjs        # MD / HTML / PDF output
```

Generated at runtime (all git-ignored): `input/`, `source/`, `translated/`, `output/`, `manifest.json`, `config.json`.

## Setup

Requirements: **Node.js 18+**. There are no npm dependencies. PDF output additionally needs Microsoft Edge, Google Chrome or Chromium installed (auto-detected; or set `assembly.browserPath`).

```bash
git clone https://github.com/AliKamil-7274/book-translation-pipeline.git book-translation-pipeline
cd book-translation-pipeline

cp config.example.json config.json          # Windows: copy config.example.json config.json
cp docs/STYLE_GUIDE_AND_GLOSSARY.template.md docs/STYLE_GUIDE_AND_GLOSSARY.md

mkdir input                                  # place YOUR licensed / public-domain PDF here
```

Edit `config.json` and the glossary for your book.

### Configuration

All scripts read `config.json` from the working directory (override with `--config <path>`). CLI flags override file values; relative paths resolve against the config file's folder.

| Key | Purpose |
| --- | --- |
| `bookTitle`, `bookSubtitle`, `author`, `series` | Metadata used on the generated cover and Markdown |
| `targetLanguage`, `targetLanguageName` | HTML `lang` code and display name |
| `inputPdf`, `sourceDir`, `translatedDir`, `outputDir` | Input / working / output locations |
| `manifestPath`, `glossaryPath` | Manifest and style-guide files |
| `maxWordsPerPart` | Maximum words per chunk (default 5500) |
| `extraction.groups` | Maps top-level PDF bookmarks (`match` regex) to a folder `key` and display `title` |
| `extraction.skipTitles` | Bookmark regexes to ignore (cover, copyright, ads…) |
| `extraction.stopTitlePattern` | Bookmark that marks the end of the content (e.g. a preview of another book) |
| `extraction.runningHeaderPatterns` | Extra regexes for running page headers to strip |
| `qa.lowRatio`, `qa.sectionRatioMin/Max` | Word-ratio thresholds (translated ÷ source) |
| `qa.autoFixes` | `{name, pattern, flags, replacement}` rules applied by `qa:section` — enforce glossary spellings |
| `qa.termChecks` | `{label, pattern, flags}` patterns reported by `qa:final` |
| `qa.checkTypography` | `true` (default): flag / auto-fix ASCII `...`, en-dash `–` and unspaced em-dashes; set `false` for languages or styles with different conventions |
| `qa.sourceStopwords` | Source-language function words used to detect untranslated phrases |
| `assembly.*` | Full-book slug, TOC title, cover note, page size, browser path |

Supported CLI overrides: `--config`, `--input-pdf`, `--source-dir`, `--translated-dir`, `--output-dir`, `--manifest`, `--glossary`, `--section`, `--target-language`, `--book-title`, `--max-words`.

Boolean flags: `--clean` (extract: delete a non-empty `sourceDir` first), `--skip-pdf-check` (`qa:final`: skip PDF verification), `--no-pdf` (assemble), `--dry-run` (`qa:section`), `--verbose` (`status`). Flags that need a value (e.g. `--section`) fail with a clear error when it is missing.

## Usage

```bash
# 1. Extract + chunk the PDF, create the manifest
npm run extract
npm run extract -- --input-pdf input/other.pdf --max-words 4000
npm run extract -- --clean             # re-extract: wipes a non-empty source/ first

# 2. Translate: for each part in the manifest, translate `sourceFile`
#    into `targetFile` following the style guide and glossary.

# 3. Track progress
npm run status
npm run status -- --section 01_part_one --verbose

# 4. Mark parts (by id, or a whole group with book:<key> / --section)
npm run mark -- translated 01_part_one_01_chapter_one_part1
npm run mark -- reviewed book:01_part_one
npm run mark -- reviewed --section 01_part_one

# 5. QA one section (auto-fix + report); --dry-run reports only
npm run qa:section -- --section 01_part_one
npm run qa:section -- 01_part_one --dry-run

# 6. Final audit of all reviewed parts and generated outputs
npm run qa:final
npm run qa:final -- --section 01_part_one   # also verifies only that group's PDF
npm run qa:final -- --skip-pdf-check        # for workflows that used --no-pdf

# 7. Assemble Markdown / HTML / PDF
npm run assemble                       # every group + the full book
npm run assemble -- --section 01_part_one
npm run assemble -- --no-pdf           # skip PDF rendering
```

`qa:section` and `qa:final` exit with code 2 when issues are found (including raw-Markdown leakage in the assembled full-book HTML), so they can gate CI or shell scripts. `mark` exits with code 1 when no section matches its arguments and reports unmatched IDs / group keys.

`extract` never deletes existing work silently: if `sourceDir` exists and is non-empty it exits with a message unless `--clean` is passed.

### Continuation parts (`part > 1`)

When a section is split into several parts, only part 1 begins with a `# Title` heading. Parts 2+ contain body paragraphs only and **must not** start with a `#` or `##` heading — `final_qa.mjs` reports `heading-in-continuation` (and `missing-heading` for part 1). `assemble_book.mjs` concatenates the parts in order and creates a single table-of-contents entry per section.

### Known PDF parser limits

The built-in parser is deliberately dependency-free and therefore limited:

- Supported: classic PDFs with `N 0 obj … endobj` objects and `/FlateDecode` (or uncompressed) streams.
- **Not supported:** `/ObjStm` compressed object streams (PDF 1.5+ cross-reference/object streams) and **encrypted** PDFs. Re-save such files as a non-encrypted PDF without object-stream compression (or use a different extraction tool) first.
- Requires a PDF outline (bookmarks) and embedded `ToUnicode` maps for reliable text; scanned/image-only PDFs yield no text.
- Top-of-page number stripping uses the page's `MediaBox` and detected Y-axis orientation; unusual layouts may need `extraction.runningHeaderPatterns`.

### Manifest schema

See [`examples/manifest.example.json`](examples/manifest.example.json). Each section has `id`, `book` (group key), `bookTitle`, `order`, `part`, `totalParts`, `title`, `startPage`, `endPage`, `wordCount`, `sourceFile`, `targetFile`, `status`.

### Suggested translation workflow

1. Fill in the glossary template (voice, terminology, formatting rules).
2. Feed each source part **together with the glossary** to your translator or model; save to `targetFile`.
3. `mark translated`, run `qa:section`, fix, then `mark reviewed`.
4. When a group is done, run `qa:final`, then `assemble`.
5. New terms discovered during translation go back into the glossary and into `qa.autoFixes` / `qa.termChecks` so every later part is checked against them.

## Legal Disclaimer

This project provides **only the technical automation infrastructure** for document processing, translation tracking, quality assurance and publishing. It **does not include, distribute or endorse** any copyrighted book text, and no translations of protected works. You **must supply your own licensed or public-domain source texts** and ensure that your use — including translation, storage and redistribution — complies with applicable copyright law and licence terms. The authors accept no liability for misuse. Provided "as is" under the [MIT License](LICENSE).

---

## Türkçe Özet

**Uzun Metin Kitap Çeviri ve Kalite Kontrol Hattı**, kitap boyutundaki metinlerin (LLM ajanları veya insan çevirmenlerle) tutarlı ve izlenebilir biçimde çevrilmesi için geliştirilmiş, bağımlılıksız bir Node.js araç setidir. Bağlam/token sınırı nedeniyle metni parçalara böler, bir **manifest** ile her parçanın durumunu (`pending` → `translated` → `reviewed`) izler, **sözlük ve üslup rehberi** ile terim tutarlılığını sağlar, otomatik **QA** (kelime oranı, tırnak/başlık denetimi, yasaklı terimler) uygular ve sonuçları Markdown / HTML / PDF olarak birleştirir. Tüm ayarlar `config.json` ve komut satırı bayrakları ile yapılır.

**Hukuki uyarı:** Bu depo yalnızca teknik otomasyon altyapısı sağlar; telifli metin içermez. Kendi lisanslı veya kamu malı kaynak metinlerinizi kullanmanız ve telif haklarına uymanız sizin sorumluluğunuzdadır.
