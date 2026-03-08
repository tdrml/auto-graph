# Publishing Automation

Automating the markdown-to-ebook build as a post-pipeline step in auto-graph.

## Overview

After the `final-review` node completes and all chapters are merged, a new pipeline node triggers the publishing build. The output is a validated EPUB (and optionally PDF) committed back to the book repository.

```
... → final-review → publish-build → (artifacts in book repo)
```

## Pipeline Node: `publish-build`

### Trigger

Runs after `final-review` completes successfully. Activated by an SQS message on `auto-graph-publish-build.fifo`.

### Input

The node receives the standard pipeline context:
- `projectId` / `runId`
- Book repo URL and default branch
- Project metadata (title, author) from DynamoDB

### Steps

1. **Clone the book repo** at the latest commit on main
2. **Validate chapter structure** — confirm each `manuscript/chapter-*.md` starts with an H1 heading
3. **Generate metadata.yaml** from project config in DynamoDB (title, author, description from kickoff YAML)
4. **Build EPUB**
   ```bash
   pandoc metadata.yaml manuscript/chapter-*.md -o artifacts/book.epub \
     --toc --toc-depth=1 \
     --epub-cover-image=cover.jpg \
     --css=style.css
   ```
5. **Run EPUBCheck** — fail the node if validation errors are found
6. **Build PDF** (optional, if a `book-template.tex` exists in the repo)
   ```bash
   pandoc metadata.yaml manuscript/chapter-*.md -o artifacts/book.pdf \
     --toc --pdf-engine=xelatex \
     --template=book-template.tex
   ```
7. **Commit artifacts** back to the book repo under `artifacts/`
8. **Post summary** to the GitHub kickoff issue with artifact paths

### Where It Fits

```
packages/
  lambdas/src/handlers/publish-build.ts   # Lambda handler
  worker/src/workers/publisher.ts          # ECS worker (if needed)
  core/src/prompts/publisher.ts            # Prompt template (if AI-assisted)
```

For a pure build (no AI), the Lambda handler can run pandoc directly without an ECS worker, since EPUB generation is fast and lightweight.

### Worker Configuration

If implemented as an ECS worker:

- `pandoc` and `epubcheck` installed in the Docker image
- For PDF: `texlive-xetex` and required fonts
- Read/write access to the book repository

### Docker Image Additions

```dockerfile
RUN apt-get update && apt-get install -y --no-install-recommends \
    pandoc \
    epubcheck \
    # For PDF support (optional, adds ~500MB):
    # texlive-xetex texlive-fonts-recommended \
    && rm -rf /var/lib/apt/lists/*
```

### ECS Task Definition

Smaller than writer/editor workers since no AI inference is needed:

```
vCPU: 0.5
Memory: 1 GB
Timeout: 5m
```

## Simpler Alternative: GitHub Actions in Book Repos

If a full pipeline node is overkill, add a GitHub Actions workflow to each book repo. This decouples publishing from auto-graph:

```yaml
name: Build Book
on:
  push:
    branches: [main]
    paths: ['manuscript/**']

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Install pandoc
        run: sudo apt-get install -y pandoc

      - name: Build EPUB
        run: |
          pandoc metadata.yaml manuscript/chapter-*.md \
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

This triggers on every manuscript change and produces a downloadable artifact. The workflow could be scaffolded into book repos by the `bootstrap-repo` handler.

## Kickoff YAML Extensions

To support publishing metadata, extend the kickoff YAML schema:

```yaml
title: "The Last Algorithm"
premise: "..."
# ... existing fields ...
publishing:
  author: "Pen Name"           # public-facing author name
  description: "Book blurb."   # used in EPUB metadata
  coverImage: "cover.jpg"      # path in repo, or URL to fetch
  trimSize: "5.5x8.5"          # for PDF/print (optional)
```

The `bootstrap-repo` handler would commit a `metadata.yaml` and optional `style.css` template when creating the book repo.

## File Structure After Build

```
book-repo/
├── artifacts/
│   ├── book.epub
│   └── book.pdf          # if print template configured
├── metadata.yaml
├── cover.jpg
├── style.css
├── manuscript/
│   ├── chapter-01.md
│   ...
```

## Implementation Checklist

1. [ ] Add `publishing` fields to kickoff YAML Zod schema in `core`
2. [ ] Update `bootstrap-repo` to scaffold `metadata.yaml` and `style.css`
3. [ ] Choose approach: pipeline node or GitHub Actions workflow
4. [ ] If pipeline node: add `publish-build` handler + SQS queue + CDK construct
5. [ ] If GitHub Actions: add workflow template to `bootstrap-repo` scaffolding
6. [ ] Add `pandoc` and `epubcheck` to worker Docker image (if pipeline node)
7. [ ] Wire `final-review` to trigger `publish-build` on completion
8. [ ] Test end-to-end with a small book (5-10 chapters)
