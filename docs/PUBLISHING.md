# Digital Publishing Guide

This document covers converting an auto-graph manuscript into publish-ready formats and distributing to ebook stores. It applies to any book produced by the pipeline.

## Output Format

Auto-graph produces a book repository with this structure:

```
manuscript/
  chapter-01.md
  chapter-02.md
  ...
outline/
  master-outline.md
  character-bible.md
  world-bible.md
notes/
  continuity-state.json
  ...
```

The `manuscript/` directory contains the source material for publishing. Each chapter is a standalone markdown file.

## Prerequisites

- [Pandoc](https://pandoc.org/) — document converter
- [EPUBCheck](https://www.w3.org/publishing/epubcheck/) — EPUB validation
- [Kindle Previewer](https://www.amazon.com/Kindle-Previewer/b?node=21381691011) — Amazon EPUB testing
- A cover image (minimum 2560x1600px for KDP) — see [Cover Design](COVER-DESIGN.md)
- Front matter, back matter, and EPUB styles — see [Manuscript Prep](MANUSCRIPT-PREP.md)
- KDP listing details (blurb, keywords, categories) — see [KDP Listing & Launch](KDP-LISTING.md)
- For PDF/print: a LaTeX distribution (e.g. TeX Live) with XeLaTeX

## Book Repository Setup

Add these files to the book repo root:

```
├── metadata.yaml          # book metadata for pandoc
├── cover.jpg              # cover image
├── style.css              # EPUB styling (fonts, margins, drop caps)
├── book-template.tex      # LaTeX template for PDF/print (optional)
```

### metadata.yaml

```yaml
---
title: "Book Title"
author: "Author Name"
lang: en-US
rights: "© 2026 Author Name. All rights reserved."
description: |
  Book description / blurb.
---
```

## Building the Manuscript

### EPUB (ebook stores)

```bash
pandoc metadata.yaml manuscript/chapter-*.md -o book.epub \
  --toc --toc-depth=1 \
  --epub-cover-image=cover.jpg \
  --css=style.css
```

### PDF (print / paperback)

```bash
pandoc metadata.yaml manuscript/chapter-*.md -o book.pdf \
  --toc --pdf-engine=xelatex \
  --template=book-template.tex
```

### Chapter Heading Requirement

Each chapter markdown file must start with an `# H1` heading for proper chapter breaks in the EPUB. Verify with:

```bash
head -1 manuscript/chapter-*.md
```

If chapters don't start with H1 headings, the EPUB will lack proper chapter navigation.

## Validation

1. **EPUBCheck** — run before uploading to any store:
   ```bash
   epubcheck book.epub
   ```
2. **Kindle Previewer** — open the EPUB in Kindle Previewer to catch KDP-specific issues. Errors or warnings here will block publication.

## Publishing Under a Pseudonym

When publishing under a pen name, different contexts require your real name vs. your pseudonym. Getting this wrong can either expose your identity or cause legal/payment issues.

### Where to use your PEN NAME (public-facing)

| Context | Field | Notes |
|---|---|---|
| Book cover | Author name | What readers see |
| Amazon KDP | Author / contributor name | Per-title setting — different pen names per book allowed |
| Other stores (Apple, Kobo, Google Play) | Author name | Same as above |
| Copyright page (inside the book) | Copyright notice | e.g. "© 2026 Pen Name. All rights reserved." |
| metadata.yaml | `author`, `rights` | Flows into EPUB metadata |
| Social media / author website | Profile | Your public author identity |
| ISBN registration (optional) | Publisher name | Register under pen name or an imprint |

### Where to use your REAL NAME (private / legal)

| Context | Field | Notes |
|---|---|---|
| KDP account info | Legal name, tax info, payment | Required for payments and 1099 tax forms. Never shown publicly. |
| Other store accounts | Account / legal name | Same — payment and tax purposes |
| US Copyright Office registration | Author's real name (optional but recommended) | You may register under a pseudonym, but providing your real name creates a clearer ownership record. If your real name appears anywhere in the work, it is no longer considered pseudonymous. |
| Business bank account | Account holder | Must match your legal identity |
| Contracts (agents, publishers, distributors) | Legal name | Binding agreements require your legal identity |

### Key Rules

- **One KDP account**: Amazon requires one account per person. Upload all pen name titles there — just change the author name per book.
- **Copyright duration**: Pseudonymous works get 95 years from publication or 120 years from creation (whichever is shorter). Works registered under your real name get life + 70 years. Providing your real name to the Copyright Office secures the longer term.
- **Don't mix names in the book**: If your legal name appears next to the copyright notice or anywhere in the book's content, the work is legally not pseudonymous. Keep the pen name consistent throughout all published material.

## Distribution Platforms

| Platform | Accepts | How to publish |
|---|---|---|
| **Amazon KDP** | EPUB, DOCX, PDF (paperback) | [kdp.amazon.com](https://kdp.amazon.com) — largest ebook market |
| **Apple Books** | EPUB | Apple Books for Authors |
| **Google Play Books** | EPUB, PDF | Google Play Books Partner Center |
| **Kobo** | EPUB | Kobo Writing Life |
| **Barnes & Noble** | EPUB | B&N Press |
| **Draft2Digital** | EPUB, DOCX | Aggregator — distributes to multiple stores from one upload |

### Print-on-Demand (Paperback)

For physical copies via KDP Print or IngramSpark, generate a PDF with correct trim size, bleed, and margins. Common trim sizes:

- 5" x 8" (standard mass market)
- 5.5" x 8.5" (trade paperback)
- 6" x 9" (larger trade)

Configure these in your LaTeX template or pandoc options.

## Automation

See [PUBLISHING-AUTOMATION.md](PUBLISHING-AUTOMATION.md) for integrating the build into the auto-graph pipeline as a post-final-review step.
