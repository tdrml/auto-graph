/**
 * Template generators for files scaffolded into new book repositories.
 *
 * Static files are exported as string constants.
 * Dynamic files are exported as functions that accept project metadata.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface BookMeta {
  title: string;
  author: string;
  repoName: string;
}

// ---------------------------------------------------------------------------
// style.css  (static)
// ---------------------------------------------------------------------------

export const STYLE_CSS = `body {
  margin: 0;
  text-align: justify;
  font-size: medium;
  font-family: Athelas, Georgia, serif;
  line-height: 1.6;
}

h1 {
  text-align: left;
  margin-top: 3em;
  margin-bottom: 1em;
  font-size: 1.8em;
}

h2 { text-align: left; }
h3 { text-align: left; }

h1, h2, h3 {
  -epub-hyphens: none;
  -webkit-hyphens: none;
  -moz-hyphens: none;
  hyphens: none;
}

p {
  text-indent: 1.5em;
  margin-top: 0;
  margin-bottom: 0;
}

p:first-of-type {
  text-indent: 0;
}

p, figcaption {
  -epub-hyphens: auto;
  -webkit-hyphens: auto;
  -moz-hyphens: auto;
  hyphens: auto;
}

p, blockquote {
  orphans: 2;
  widows: 2;
}

blockquote {
  margin: 1em 2em;
  font-style: italic;
}

hr {
  border: none;
  text-align: center;
  margin: 1.5em 0;
}

hr::before {
  content: "* * *";
  letter-spacing: 0.5em;
}

h1, h2, h3, h4, h5, h6,
table, img, figure {
  page-break-inside: avoid;
}

h1, h2, h3 {
  page-break-after: avoid;
}
`;

// ---------------------------------------------------------------------------
// generate_cover.py  (static)
// ---------------------------------------------------------------------------

export const GENERATE_COVER_PY = `#!/usr/bin/env python3
"""
Generate book cover image using Gemini 3 Pro Image API.

Required environment variables:
  NANOBANANA_GEMINI_API_KEY  - Google AI API key
  NANOBANANA_MODEL           - Model name (default: gemini-3-pro-image-preview)

Usage:
  python3 scripts/generate_cover.py --prompt "A photorealistic scene of..."
  python3 scripts/generate_cover.py --size 2K --ratio 9:16 --output cover.jpg
"""

import argparse
import base64
import json
import os
import sys
import urllib.request
import urllib.error


def generate_cover(prompt: str, image_size: str, aspect_ratio: str, output_path: str):
    api_key = os.environ.get("NANOBANANA_GEMINI_API_KEY")
    if not api_key:
        print("Error: NANOBANANA_GEMINI_API_KEY environment variable not set")
        sys.exit(1)

    model = os.environ.get("NANOBANANA_MODEL", "gemini-3-pro-image-preview")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["TEXT", "IMAGE"],
            "imageConfig": {
                "imageSize": image_size,
                "aspectRatio": aspect_ratio,
            },
        },
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    print(f"Calling {model} at {image_size} with {aspect_ratio} aspect ratio...")
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            result = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        body = e.read().decode()
        print(f"HTTP {e.code}: {body[:800]}")
        sys.exit(1)

    candidates = result.get("candidates", [])
    saved = False
    for candidate in candidates:
        parts = candidate.get("content", {}).get("parts", [])
        for part in parts:
            if "inlineData" in part:
                img_data = part["inlineData"]
                mime = img_data.get("mimeType", "image/png")
                raw = base64.b64decode(img_data["data"])
                with open(output_path, "wb") as f:
                    f.write(raw)
                print(f"Image saved to: {output_path}")
                print(f"MIME type: {mime}")
                print(f"File size: {len(raw):,} bytes")
                saved = True
            elif "text" in part:
                print(f"Model text: {part['text'][:300]}")

    if not saved:
        print("No image returned!")
        print(json.dumps(result, indent=2)[:1000])
        sys.exit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Generate book cover via Gemini API")
    parser.add_argument("--size", default="4K", choices=["512", "1K", "2K", "4K"],
                        help="Output image size (default: 4K)")
    parser.add_argument("--ratio", default="9:16",
                        help="Aspect ratio (default: 9:16)")
    parser.add_argument("--output", default="cover_draft_4k.jpg",
                        help="Output file path (default: cover_draft_4k.jpg)")
    parser.add_argument("--prompt", required=True,
                        help="Prompt describing the cover image to generate")
    args = parser.parse_args()

    generate_cover(args.prompt, args.size, args.ratio, args.output)
`;

// ---------------------------------------------------------------------------
// .github/workflows/build-book.yml
// ---------------------------------------------------------------------------

/**
 * Generate the build-book workflow file.
 * @param repoName  — used for the output epub filename
 * @param enablePushTrigger — false during bootstrap (dispatch-only),
 *                            true after final-review (auto-build on push)
 */
export function buildBookWorkflow(repoName: string, enablePushTrigger: boolean): string {
  const trigger = enablePushTrigger
    ? `on:
  push:
    branches: [main]
    paths: ['manuscript/**', 'metadata.yaml', 'style.css', 'cover.jpg']
  workflow_dispatch:`
    : `on:
  workflow_dispatch:`;

  return `name: Build Book

${trigger}

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Install pandoc
        run: sudo apt-get update && sudo apt-get install -y pandoc

      - name: Build EPUB
        run: |
          pandoc metadata.yaml \\
            manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \\
            -o ${repoName}.epub \\
            --toc --toc-depth=1 \\
            --epub-cover-image=cover.jpg \\
            --css=style.css

      - name: Validate EPUB
        run: |
          sudo apt-get install -y epubcheck
          epubcheck ${repoName}.epub

      - name: Upload artifact
        uses: actions/upload-artifact@v4
        with:
          name: ebook
          path: ${repoName}.epub
`;
}

// ---------------------------------------------------------------------------
// metadata.yaml
// ---------------------------------------------------------------------------

export function metadataYaml(meta: BookMeta): string {
  const year = new Date().getFullYear();
  return `---
title: "${meta.title}"
author: "${meta.author}"
lang: en-US
rights: "\\u00A9 ${year} ${meta.author}. All rights reserved."
description: |
  TODO: Add a 2-3 sentence description of the book for EPUB metadata.
---
`;
}

// ---------------------------------------------------------------------------
// kdp.yaml  (stub)
// ---------------------------------------------------------------------------

export function kdpYaml(meta: BookMeta): string {
  return `# Amazon KDP listing configuration
# Reference: https://kdp.amazon.com/en_US/help/topic/G202172740

title: "${meta.title}"
author: "${meta.author}"
launch_price: 0.99
launch_royalty: 35%
permanent_price: 2.99
permanent_royalty: 70%

# Sales blurb (for KDP book description — NOT the EPUB metadata description)
# Paste this HTML directly into the KDP description field.
# Reference: https://kdp.amazon.com/en_US/help/topic/G201189630
blurb: |
  TODO: Write the KDP sales blurb in HTML format.

# Backend keywords (7 slots, combine terms per slot for maximum reach)
keywords:
  - "TODO keyword slot 1"
  - "TODO keyword slot 2"
  - "TODO keyword slot 3"
  - "TODO keyword slot 4"
  - "TODO keyword slot 5"
  - "TODO keyword slot 6"
  - "TODO keyword slot 7"

# Categories (KDP allows 3)
categories:
  - "TODO > Category 1"
  - "TODO > Category 2"
  - "TODO > Category 3"

# KDP Select enrollment (exclusive to Amazon, enables Kindle Unlimited)
kdp_select: true
`;
}

// ---------------------------------------------------------------------------
// PUBLISHING.md
// ---------------------------------------------------------------------------

export function publishingGuide(meta: BookMeta): string {
  return `# Digital Publishing Guide

This document covers converting the manuscript from markdown chapters into publish-ready formats and distributing to ebook stores.

## Prerequisites

- [Pandoc](https://pandoc.org/) — document converter
- [EPUBCheck](https://www.w3.org/publishing/epubcheck/) — EPUB validation
- [Kindle Previewer](https://www.amazon.com/Kindle-Previewer/b?node=21381691011) — Amazon EPUB testing
- A cover image (minimum 2560x1600px for KDP)
- For PDF/print: a LaTeX distribution (e.g. TeX Live) with XeLaTeX

## Repository Layout

\`\`\`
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
\`\`\`

## Building the Manuscript

### EPUB (ebook stores)

\`\`\`bash
pandoc metadata.yaml \\
  manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \\
  -o ${meta.repoName}.epub \\
  --toc --toc-depth=1 \\
  --epub-cover-image=cover.jpg \\
  --css=style.css
\`\`\`

This is automated via GitHub Actions — see \`.github/workflows/build-book.yml\` or trigger manually from the Actions tab. The EPUB artifact is downloadable from each workflow run.

### PDF (print / paperback)

\`\`\`bash
pandoc metadata.yaml \\
  manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \\
  -o ${meta.repoName}.pdf \\
  --toc --pdf-engine=xelatex \\
  --template=book-template.tex
\`\`\`

### Chapter Heading Requirement

Each chapter markdown file must start with an \`# H1\` heading for proper chapter breaks in the EPUB. Verify with:

\`\`\`bash
head -1 manuscript/chapter-*.md
\`\`\`

## Validation

1. **EPUBCheck** — run before uploading to any store:
   \`\`\`bash
   epubcheck ${meta.repoName}.epub
   \`\`\`
2. **Kindle Previewer** — open the EPUB in Kindle Previewer to catch KDP-specific issues. Errors or warnings here will block publication.

## Cover Art

Generate cover art using the included script:

\`\`\`bash
python3 scripts/generate_cover.py \\
  --prompt "Describe your cover scene here..." \\
  --size 4K \\
  --output cover_draft_4k.jpg
\`\`\`

Requirements:
- **Minimum size**: 2560x1600px (KDP requires 10:16 ratio)
- **Environment variable**: \`NANOBANANA_GEMINI_API_KEY\` must be set
- Review the draft, iterate on the prompt, then save the final version as \`cover.jpg\` at 1600x2560px

## Publishing Under a Pseudonym

When publishing under a pen name, different contexts require your real name vs. your pseudonym. Getting this wrong can either expose your identity or cause legal/payment issues.

### Where to use your PEN NAME (public-facing)

| Context | Field | Notes |
|---|---|---|
| Book cover | Author name | What readers see |
| Amazon KDP | Author / contributor name | Per-title setting — you can use different pen names per book |
| Other stores (Apple, Kobo, Google Play) | Author name | Same as above |
| Copyright page (inside the book) | Copyright notice | e.g. "© 2026 ${meta.author}. All rights reserved." |
| metadata.yaml | \`author\`, \`rights\` | Flows into EPUB metadata |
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

The sales blurb, backend keywords, categories, and pricing are stored in \`kdp.yaml\`. This file is not used by the EPUB build — it's a reference for the KDP upload form.
`;
}
