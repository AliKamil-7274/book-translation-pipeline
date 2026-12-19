# [Book Title] — Style Guide and Terminology Glossary ([Target Language])

This guide is the binding standard for every translator and editor (human or AI agent) working on *[Book Title]*. Replace every `[bracketed]` placeholder before translation starts, then keep the glossary updated as the project grows.

---

## 1. Narrator Voice and Literary Style

- **Narrator:** [Narration person and tense; who speaks in most sections.] Voice: **[tone 1]**, **[tone 2]**, **[tone 3]**.
- **Natural target-language prose:** Do not copy source-language syntax word for word. Build sentences with the rhythm of [Target Language].
- **Dialogue:** Give every character a distinct voice:
  - *[Character A]:* [register, attitude, speech habits].
  - *[Character B]:* [register, attitude, speech habits].
  - *[Character C]:* [register, attitude, speech habits].
- **Tense:** [Rule for narrative tense and for tense shifts in tense or flashback passages.]
- **Atmosphere:** [Describe the tone and setting that must be preserved.]

---

## 2. Terminology Glossary

### A. Translated Terms (Consistency Mandatory)

| Source Term | Target Term | Notes |
| --- | --- | --- |
|  |  |  |
|  |  |  |
|  |  |  |

### B. Terms Kept in the Original Language

Do not translate these terms. When adding target-language suffixes, separate them with an apostrophe where the language requires it.

- **Institutions and Organisations:** *[term]*, *[term]*.
- **Objects and Equipment:** *[term]*, *[term]*.
- **Technology and Communication:** *[term]*, *[term]*.
- **Culture, Setting and Specialised Terms:** *[term]*, *[term]*.
- **Proper Names:** Keep all character, place, organisation and vehicle or vessel names in the original form.
  - Main characters: *[name]*, *[name]*, *[name]*.

### C. Additional Terms — [Section / Volume 1]

| Source Term | Target Term | Notes |
| --- | --- | --- |
|  |  |  |
|  |  |  |

### D. Additional Terms — [Section / Volume 2]

| Source Term | Target Term | Notes |
| --- | --- | --- |
|  |  |  |
|  |  |  |

### E. Additional Terms — [Section / Volume 3]

| Source Term | Target Term | Notes |
| --- | --- | --- |
|  |  |  |
|  |  |  |

---

## 3. Formatting and Punctuation Rules

1. **Quotation marks:** Use curly double quotes `“...”` for all direct speech and curly single quotes `‘...’` for quotes nested inside quotes.
2. **Apostrophes:** Attach suffixes to proper names and original terms with the curly apostrophe `’` — consistently throughout the whole document.
3. **Italics:**
   - Inner thoughts and unspoken or non-verbal communication, and transmitted messages (radio, letters, data feeds) are *italic*.
   - Foreign-language phrases, quoted prayers, songs or scripture, and titles of books, works or vessels are *italic*.
4. **Headings:**
   - Work / part title: `# TITLE`.
   - Chapter heading: `## Chapter Label` — one convention for the whole book.
   - **Continuation files (`part > 1`) must NOT start with a `#` or `##` heading.** Only the first part of a section carries the heading; later parts contain body paragraphs only (`final_qa.mjs` reports `heading-in-continuation` otherwise).
5. **Scene breaks:** Mark scene changes inside a chapter with a blank line, `***`, and another blank line.
6. **Numbers and measurements:** [Rule for spelling out small numbers versus digits; rule for codes, dates and units.]
7. **Documents inside the text:** Letters, reports, logs and poems are translated completely and keep their original structure (line breaks, block quotes with `>` and so on).
8. **Dashes and ellipses:** Use the em-dash `—` (spaced) and the single ellipsis character `…`; never ASCII `...` or en-dash `–`.

---

## 4. Strict Completeness Rule

- **Not a single sentence, paragraph, description, dialogue line or record of the source may be skipped, summarised or merged.**
- The translation should normally be about **[X]%–[Y]%** of the source word count; below **[Z]%** is treated as a probable omission (see `qa.lowRatio` in `config.json`).
- When you meet an uncertain or very specific term, choose the best contextual literary equivalent and report it in a `New Terms` list in your final note so it can be added to this glossary.

---

## 5. Quick Post-Translation Self-Check

Before handing in a file, verify:

1. Do the first and last paragraphs match the source exactly in content?
2. Is any scene, dialogue or description missing?
3. Are the key glossary terms ([term], [term], [term]) used exactly as specified?
4. Are quotation marks `“...”` and scene breaks `***` consistent?
5. Does the prose read as if written by an experienced author in the target language rather than as a translation?
