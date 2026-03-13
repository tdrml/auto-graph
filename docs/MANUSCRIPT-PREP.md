# Manuscript Prep

Preparing an auto-graph manuscript for EPUB publishing: front matter, back matter, typography, and assembly order.

## Assembly Order

Pandoc builds the EPUB by concatenating files in the order given. The correct order is:

```
metadata.yaml → frontmatter.md → chapter-01.md ... chapter-NN.md → backmatter.md
```

The pandoc command:

```bash
pandoc metadata.yaml \
  manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \
  -o book.epub \
  --toc --toc-depth=1 \
  --epub-cover-image=cover.jpg \
  --css=style.css
```

The `chapter-*.md` glob sorts alphabetically, so zero-padded chapter numbers (`chapter-01`, `chapter-02`, ..., `chapter-80`) maintain order automatically.

Each chapter file must start with an `# H1` heading for proper EPUB chapter breaks and TOC generation.

## Front Matter

The copyright page goes in `manuscript/frontmatter.md`. It appears after the cover and before the table of contents.

### Template

```markdown
\pagebreak

::: {.center}

*Book Title*

Copyright (c) YEAR Author Name

All rights reserved. No part of this book may be reproduced, stored in a
retrieval system, or transmitted in any form or by any means without the
prior written permission of the author, except for brief quotations in
reviews.

This is a work of fiction. Names, characters, businesses, places, events,
and incidents are either products of the author's imagination or used in
a fictitious manner. Any resemblance to actual persons, living or dead,
or actual events is purely coincidental.

:::

\pagebreak
```

### Notes

- `\pagebreak` is a pandoc directive that forces a page break in the EPUB
- `::: {.center}` is a pandoc fenced div that centers the block (requires the `style.css` below to style it)
- No ISBN is needed for Amazon KDP ebook-only. Only purchase an ISBN (from Bowker in the US) if distributing to Apple Books, Kobo, or libraries
- The fiction disclaimer is standard for novels. Non-fiction books replace it with appropriate disclaimers for their subject matter
- Use the pen name, not the real name, in the copyright notice (see [PUBLISHING.md](PUBLISHING.md) pseudonym section)

## Back Matter

The author's note and review request go in `manuscript/backmatter.md`. This is the last thing readers see after finishing the book — it's the highest-conversion moment for review requests.

### Template

```markdown
# A Note from the Author

Thank you for reading *Book Title*. [1-2 sentences about the book's
inspiration or what drew the author to write it. Keep it personal and
genuine.]

[1-2 sentences about what's next — more stories coming, a series, etc.
Give readers a reason to remember the author name.]

If you enjoyed this book, a short review on Amazon would mean the world.
Reviews help other readers find the book, and for a new author, every
single one matters.

If you're interested in beta reading future work and getting early access
to what's next, I'd love to hear from you:

**readers@authorname.com**

Thanks for taking a chance on a debut. It means more than you know.

-- Author Name
```

### What to Include

| Section | Purpose | Required |
|---|---|---|
| Personal note | Builds reader connection at peak engagement | Yes |
| Review request | Drives Amazon reviews — critical for discoverability | Yes |
| Reader email | Collects beta readers / mailing list for future books | Recommended |
| "Also by" list | Cross-promotes other titles | When applicable |
| Series preview | Teases next book to drive pre-orders / follows | When applicable |

### What NOT to Include

- **An editors@ or submissions@ email** — signals the book wasn't professionally edited, which plants doubt
- **Long self-promotional paragraphs** — readers just finished a book, respect their time
- **Links that don't work in ebooks** — test all URLs in the EPUB. Plain email addresses are safer than URLs since ereader link handling varies

## Style.css

The EPUB stylesheet controls typography and layout. This template follows ebook typography best practices (serif body, justified text, paragraph indentation, section break markers).

### Template

```css
body {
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
```

### Design Decisions

| Choice | Why |
|---|---|
| Athelas / Georgia / serif | Serif fonts are the standard for long-form reading. Athelas is available on Apple devices; Georgia is the universal fallback. |
| Justified text | Standard for published books. Combined with auto-hyphenation to avoid rivers. |
| 1.5em paragraph indent, no inter-paragraph spacing | Book convention. Web-style spacing between paragraphs looks unprofessional in ebooks. |
| First paragraph no indent | Typographic convention — the first paragraph after a heading has no indent. |
| `* * *` section breaks | `hr` elements render as centered asterisks, the standard scene break marker in fiction. |
| Orphan/widow control | Prevents single lines stranded at the top or bottom of a page. |
| 3em top margin on H1 | Creates visual breathing room at chapter starts. Ereaders handle page breaks automatically, but the margin ensures spacing even when page breaks don't land perfectly. |
| Hyphens disabled on headings | Hyphenated chapter titles look broken. |

## Metadata.yaml

EPUB metadata is separate from the KDP sales listing. This goes into the EPUB file itself.

### Template

```yaml
---
title: "Book Title"
author: "Author Name"
lang: en-US
rights: "\u00A9 YEAR Author Name. All rights reserved."
description: |
  A 2-3 sentence description of the book for EPUB metadata. This is NOT
  the sales blurb — it appears in ebook reader library views and metadata
  catalogs. Keep it concise and factual.
---
```

The `\u00A9` is the copyright symbol. Pandoc interprets YAML unicode escapes.

## GitHub Actions Build Workflow

Automate the EPUB build on every manuscript change. Save as `.github/workflows/build-book.yml` in the book repository.

```yaml
name: Build Book

on:
  push:
    branches: [main]
    paths: ['manuscript/**', 'metadata.yaml', 'style.css', 'cover.jpg']
  workflow_dispatch:

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Install pandoc
        run: sudo apt-get update && sudo apt-get install -y pandoc

      - name: Build EPUB
        run: |
          pandoc metadata.yaml \
            manuscript/frontmatter.md manuscript/chapter-*.md manuscript/backmatter.md \
            -o book.epub \
            --toc --toc-depth=1 \
            --epub-cover-image=cover.jpg \
            --css=style.css

      - name: Validate EPUB
        run: |
          sudo apt-get install -y epubcheck
          epubcheck book.epub

      - name: Upload artifact
        uses: actions/upload-artifact@v4
        with:
          name: ebook
          path: book.epub
```

This triggers on any push to `main` that changes manuscript files, metadata, styles, or the cover. Also supports manual dispatch. The built EPUB is available as a downloadable artifact from the Actions tab.

## Automation Notes

For auto-graph pipeline integration:

1. The `bootstrap-repo` handler should scaffold `frontmatter.md`, `backmatter.md`, `style.css`, `metadata.yaml`, and the build workflow into each new book repo
2. Front matter is fully templatable from kickoff YAML (title, author, year)
3. Back matter needs the author's note paragraph generated — this could be an AI step or a placeholder for manual editing
4. `style.css` is generic and can be committed as-is for all books
5. The build workflow template should parameterize the output filename from the book title
