# Digital Publishing Guide

This document covers converting the manuscript from markdown chapters into publish-ready formats and distributing to ebook stores.

## Prerequisites

- [Pandoc](https://pandoc.org/) — document converter
- [EPUBCheck](https://www.w3.org/publishing/epubcheck/) — EPUB validation
- [Kindle Previewer](https://www.amazon.com/Kindle-Previewer/b?node=21381691011) — Amazon EPUB testing
- A cover image (minimum 2560x1600px for KDP)
- For PDF/print: a LaTeX distribution (e.g. TeX Live) with XeLaTeX

## Repository Layout

```
├── .github/workflows/
│   └── build-book.yml         # GitHub Actions workflow (EPUB build + validation)
├── metadata.yaml              # Book metadata for pandoc (title, author, description)
├── kdp.yaml                   # KDP listing config (sales blurb, keywords, categories, pricing)
├── cover.jpg                  # Cover image (1600x2560, KDP 10:16 ratio)
├── style.css                  # EPUB stylesheet (serif typography, justified text)
├── scripts/
│   └── generate_cover.py      # Gemini 3 Pro cover generation script
├── manuscript/
│   ├── frontmatter.md         # Copyright page
│   ├── chapter-01.md
│   ...
│   └── chapter-NN.md
│   └── backmatter.md          # Author note + review request
```

## Building the Manuscript

### EPUB (ebook stores)

```bash
pandoc metadata.yaml \
  manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \
  -o <repo-name>.epub \
  --toc --toc-depth=1 \
  --epub-cover-image=cover.jpg \
  --css=style.css
```

This is automated via GitHub Actions — see `.github/workflows/build-book.yml` or trigger manually from the Actions tab. The EPUB artifact is downloadable from each workflow run.

### PDF (print / paperback)

```bash
pandoc metadata.yaml \
  manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \
  -o <repo-name>.pdf \
  --toc --pdf-engine=xelatex \
  --template=book-template.tex
```

### Chapter Heading Requirement

Each chapter markdown file must start with an `# H1` heading for proper chapter breaks in the EPUB. Verify with:

```bash
head -1 manuscript/chapter-*.md
```

## Validation

1. **EPUBCheck** — run before uploading to any store:
   ```bash
   epubcheck <repo-name>.epub
   ```
2. **Kindle Previewer** — open the EPUB in Kindle Previewer to catch KDP-specific issues. Errors or warnings here will block publication.

## Cover Art

Generate cover art using the included script:

```bash
python3 scripts/generate_cover.py \
  --prompt "Describe your cover scene here..." \
  --size 4K \
  --output cover_draft_4k.jpg
```

Requirements:
- **Minimum size**: 2560x1600px (KDP requires 10:16 ratio)
- **Environment variable**: `NANOBANANA_GEMINI_API_KEY` must be set
- Review the draft, iterate on the prompt, then save the final version as `cover.jpg` at 1600x2560px

## Publishing Under a Pseudonym

When publishing under a pen name, different contexts require your real name vs. your pseudonym. Getting this wrong can either expose your identity or cause legal/payment issues.

### Where to use your PEN NAME (public-facing)

| Context | Field | Notes |
|---|---|---|
| Book cover | Author name | What readers see |
| Amazon KDP | Author / contributor name | Per-title setting — you can use different pen names per book |
| Other stores (Apple, Kobo, Google Play) | Author name | Same as above |
| Copyright page (inside the book) | Copyright notice | e.g. "© 2026 Your Pen Name. All rights reserved." |
| metadata.yaml | `author`, `rights` | Flows into EPUB metadata |
| Social media / author website | Profile | Your public author identity |
| ISBN registration (optional) | Publisher name | You can register under a pen name or imprint |

### Where to use your REAL NAME (private / legal)

| Context | Field | Notes |
|---|---|---|
| KDP account info | Legal name, tax info, payment | Required for payments and 1099 tax forms. Never shown publicly. |
| Other store accounts | Account / legal name | Same — payment and tax purposes |
| US Copyright Office registration | Author's real name (optional but recommended) | You may register under a pseudonym, but providing your real name creates a clearer ownership record. |
| Business bank account | Account holder | Must match your legal identity |
| Contracts (agents, publishers, distributors) | Legal name | Binding agreements require your legal identity |

### Key Rules

- **One KDP account**: Amazon requires one account per person. Upload all pen name titles there, just change the author name per book.
- **Copyright duration**: Pseudonymous works get 95 years from publication or 120 years from creation (whichever is shorter). Works registered under your real name get life + 70 years.
- **Don't mix names in the book**: If your legal name appears next to the copyright notice or anywhere in the book's content, the work is legally not pseudonymous.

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

## KDP Listing Configuration

The sales blurb, backend keywords, categories, and pricing are stored in `kdp.yaml`. This file is not used by the EPUB build — it's a reference for the KDP upload form.
