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
// generate_audiobook.py  (dynamic — genre injected into TTS prompt)
// ---------------------------------------------------------------------------

export function generateAudiobookPy(genre: string): string {
  return `#!/usr/bin/env python3
"""Generate audiobook audio from manuscript chapter files using Gemini TTS."""

import argparse
import datetime
import os
import re
import struct
import subprocess
import sys
import time
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from google import genai
from google.genai import types


# Voices well-suited for narration:
#   Orus    - deep, measured male
#   Charon  - dark, gravelly male
#   Gacrux  - mature, seasoned
#   Kore    - clear, serious female
#   Aoede   - warm, expressive female
#   Puck    - versatile, neutral
DEFAULT_VOICE = "Aoede"

MODEL = "gemini-2.5-pro-preview-tts"
SAMPLE_RATE = 24000
CHANNELS = 1
SAMPLE_WIDTH = 2

# Pro TTS holds quality at ~900 words (~5-6 min), avoids degradation
# near the 8.3 min ceiling. Splits at paragraph boundaries.
MAX_WORDS_PER_CHUNK = 900

# Rate limits for Pro TTS free tier.
RPM_LIMIT = 10   # requests per minute
RPD_LIMIT = 50   # requests per day


def extract_title(text: str) -> str | None:
    """Extract chapter title from markdown heading."""
    match = re.match(r"^#+ (.+)", text)
    return match.group(1).strip() if match else None


def strip_markdown(text: str) -> str:
    """Remove markdown formatting, keeping clean prose for narration."""
    text = re.sub(r"^#+ .*\\n*", "", text)
    text = re.sub(r"\\*{1,3}(.+?)\\*{1,3}", r"\\1", text)
    text = re.sub(r"^[-*] ", "", text, flags=re.MULTILINE)
    text = re.sub(r"\\n{3,}", "\\n\\n", text)
    return text.strip()


def split_into_chunks(text: str, max_words: int = MAX_WORDS_PER_CHUNK) -> list[str]:
    """Split text into chunks at paragraph boundaries, respecting word limit."""
    paragraphs = text.split("\\n\\n")
    chunks = []
    current_chunk = []
    current_words = 0

    for para in paragraphs:
        para = para.strip()
        if not para:
            continue
        para_words = len(para.split())

        # If a single paragraph exceeds the limit, split at sentence boundaries
        if para_words > max_words:
            if current_chunk:
                chunks.append("\\n\\n".join(current_chunk))
                current_chunk = []
                current_words = 0
            sentences = re.split(r'(?<=[.!?])\\s+', para)
            sent_chunk = []
            sent_words = 0
            for sent in sentences:
                sw = len(sent.split())
                if sent_words + sw > max_words and sent_chunk:
                    chunks.append(" ".join(sent_chunk))
                    sent_chunk = []
                    sent_words = 0
                sent_chunk.append(sent)
                sent_words += sw
            if sent_chunk:
                chunks.append(" ".join(sent_chunk))
            continue

        if current_words + para_words > max_words and current_chunk:
            chunks.append("\\n\\n".join(current_chunk))
            current_chunk = []
            current_words = 0

        current_chunk.append(para)
        current_words += para_words

    if current_chunk:
        chunks.append("\\n\\n".join(current_chunk))

    return chunks


def trim_trailing_silence(pcm_data: bytes, threshold: int = 50) -> bytes:
    """Remove trailing silence from PCM audio data."""
    samples = struct.unpack(f"<{len(pcm_data) // SAMPLE_WIDTH}h", pcm_data)
    end = len(samples)
    while end > 0 and abs(samples[end - 1]) < threshold:
        end -= 1
    # Keep a tiny tail (~0.1s) to avoid hard cuts
    end = min(end + int(SAMPLE_RATE * 0.1), len(samples))
    return struct.pack(f"<{end}h", *samples[:end])


def save_wav(filename: str, pcm_data: bytes) -> None:
    """Save raw PCM audio data to a WAV file."""
    with wave.open(filename, "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(SAMPLE_WIDTH)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm_data)


def wav_to_mp3(wav_path: Path, mp3_path: Path) -> bool:
    """Convert WAV to MP3 using ffmpeg. Returns True on success."""
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(wav_path), "-codec:a", "libmp3lame",
             "-qscale:a", "2", str(mp3_path)],
            capture_output=True, check=True,
        )
        return True
    except (subprocess.CalledProcessError, FileNotFoundError):
        return False


def generate_chunk_audio(text: str, voice: str, client: genai.Client,
                         chunk_num: int, total_chunks: int,
                         label: str = "") -> bytes:
    """Send a text chunk to Gemini TTS and return trimmed PCM audio bytes."""
    prefix = f"[{label}] " if label else ""
    t0 = datetime.datetime.now()
    print(f"  {prefix}Chunk {chunk_num}/{total_chunks} ({len(text.split())} words) "
          f"[{t0.strftime('%H:%M:%S')}] sending...", flush=True)

    prompt = (
        "Read the following excerpt from a ${genre} story. "
        "Use an expressive, engaging pace appropriate for the genre. "
        "Let dialogue feel natural and distinct from narration. "
        "Pause slightly at paragraph breaks.\\n\\n"
        f"{text}"
    )

    response = client.models.generate_content(
        model=MODEL,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_modalities=["AUDIO"],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(
                        voice_name=voice,
                    )
                )
            ),
        ),
    )

    t1 = datetime.datetime.now()
    elapsed = (t1 - t0).total_seconds()

    if not response.candidates or not response.candidates[0].content:
        print(f"  {prefix}Chunk {chunk_num}/{total_chunks} "
              f"[{t1.strftime('%H:%M:%S')}] EMPTY after {elapsed:.1f}s", flush=True)
        raise RuntimeError(f"Empty response for chunk {chunk_num}/{total_chunks}")

    raw_audio = response.candidates[0].content.parts[0].inline_data.data
    audio_sec = len(raw_audio) / (SAMPLE_RATE * SAMPLE_WIDTH)
    print(f"  {prefix}Chunk {chunk_num}/{total_chunks} "
          f"[{t1.strftime('%H:%M:%S')}] {audio_sec:.0f}s audio in {elapsed:.0f}s", flush=True)
    return trim_trailing_silence(raw_audio)


def generate_audio_for_chapter(chapter_path: Path, voice: str,
                               client: genai.Client) -> bytes:
    """Generate audio for a full chapter, chunking and stitching."""
    raw_text = chapter_path.read_text()
    title = extract_title(raw_text)
    clean_text = strip_markdown(raw_text)
    chunks = split_into_chunks(clean_text)
    label = chapter_path.stem

    # Prepend title to the first chunk so it's read aloud naturally
    if title and chunks:
        chunks[0] = f"{title}.\\n\\n{chunks[0]}"

    print(f"\\n{'='*60}", flush=True)
    print(f"  {label}: {len(clean_text.split())} words -> {len(chunks)} chunks", flush=True)
    print(f"{'='*60}", flush=True)

    all_audio = bytearray()

    for i, chunk in enumerate(chunks, 1):
        for attempt in range(3):
            try:
                audio = generate_chunk_audio(chunk, voice, client, i, len(chunks), label)
                break
            except (RuntimeError, AttributeError) as e:
                if attempt < 2:
                    wait = 5 * (attempt + 1)
                    print(f"  [{label}] Retry in {wait}s ({e})...", flush=True)
                    time.sleep(wait)
                else:
                    raise
        all_audio.extend(audio)
        # 0.75s silence between chunks
        if i < len(chunks):
            silence = b'\\x00' * int(SAMPLE_RATE * SAMPLE_WIDTH * 0.75)
            all_audio.extend(silence)

    # 3s silence at end of chapter
    all_audio.extend(b'\\x00' * int(SAMPLE_RATE * SAMPLE_WIDTH * 3.0))

    return bytes(all_audio)


def process_chapter(chapter_path: Path, output_dir: Path, voice: str,
                    client: genai.Client, fmt: str) -> Path | None:
    """Generate audio for a single chapter. Returns output path or None on failure."""
    try:
        audio_data = generate_audio_for_chapter(chapter_path, voice, client)
    except Exception as e:
        print(f"  [{chapter_path.stem}] ERROR: {e}", flush=True)
        return None

    wav_path = output_dir / chapter_path.with_suffix(".wav").name
    save_wav(str(wav_path), audio_data)
    duration_sec = len(audio_data) / (SAMPLE_RATE * SAMPLE_WIDTH * CHANNELS)

    if fmt == "mp3":
        mp3_path = wav_path.with_suffix(".mp3")
        if wav_to_mp3(wav_path, mp3_path):
            wav_path.unlink()
            size_mb = mp3_path.stat().st_size / (1024 * 1024)
            print(f"  [{chapter_path.stem}] DONE: {mp3_path.name} "
                  f"({size_mb:.1f} MB, ~{duration_sec/60:.1f} min)", flush=True)
            return mp3_path
        else:
            print(f"  [{chapter_path.stem}] MP3 failed, keeping WAV", flush=True)
            fmt = "wav"

    if fmt == "wav":
        size_mb = wav_path.stat().st_size / (1024 * 1024)
        print(f"  [{chapter_path.stem}] DONE: {wav_path.name} "
              f"({size_mb:.1f} MB, ~{duration_sec/60:.1f} min)", flush=True)
        return wav_path


def main():
    parser = argparse.ArgumentParser(description="Generate audiobook from chapter files")
    parser.add_argument("chapter", nargs="+", help="Path(s) to chapter markdown file(s)")
    parser.add_argument("-o", "--output", help="Output file path (single chapter) or directory (batch)")
    parser.add_argument("-v", "--voice", default=DEFAULT_VOICE,
                        help=f"Voice name (default: {DEFAULT_VOICE})")
    parser.add_argument("-f", "--format", choices=["wav", "mp3"], default="mp3",
                        help="Output format (default: mp3)")
    parser.add_argument("--api-key", help="Google API key (or set NANOBANANA_GEMINI_API_KEY env var)")
    parser.add_argument("--parallel", type=int, default=3,
                        help="Max parallel chapters (default: 3, capped by RPM)")
    parser.add_argument("--list-voices", action="store_true",
                        help="List available voices and exit")
    args = parser.parse_args()

    if args.list_voices:
        voices = [
            "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus",
            "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus",
            "Umbriel", "Algieba", "Despina", "Erinome", "Algenib",
            "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar",
            "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi",
            "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
        ]
        print("Available voices:")
        for v in voices:
            print(f"  {v}")
        return

    # Resolve API key
    api_key = args.api_key or os.environ.get("NANOBANANA_GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    client = genai.Client(api_key=api_key) if api_key else genai.Client()

    chapter_paths = [Path(c) for c in args.chapter]
    for p in chapter_paths:
        if not p.exists():
            print(f"Error: {p} not found", file=sys.stderr)
            sys.exit(1)

    # Sort chapters naturally
    chapter_paths.sort(key=lambda p: int(re.search(r'\\d+', p.stem).group()) if re.search(r'\\d+', p.stem) else 0)

    # Determine output directory
    if args.output:
        output_dir = Path(args.output)
    else:
        output_dir = chapter_paths[0].parent / "audiobook"

    output_dir.mkdir(parents=True, exist_ok=True)

    # Estimate total API calls
    total_calls = 0
    for p in chapter_paths:
        text = strip_markdown(p.read_text())
        total_calls += len(split_into_chunks(text))

    print(f"Generating {len(chapter_paths)} chapters ({total_calls} API calls)")
    print(f"Voice:    {args.voice}")
    print(f"Model:    {MODEL}")
    print(f"Format:   {args.format}")
    print(f"Parallel: {args.parallel}")
    print(f"Output:   {output_dir}/")
    print(f"Rate:     ~1x realtime (Pro TTS), expect ~{total_calls * 4}-{total_calls * 5} min")

    if total_calls > RPD_LIMIT:
        print(f"\\nWARNING: {total_calls} calls exceeds daily limit of {RPD_LIMIT}!", flush=True)

    # Cap parallelism: each chapter has ~2 chunks, so N parallel chapters
    # means ~2N concurrent requests. Stay under RPM of 10.
    max_parallel = min(args.parallel, RPM_LIMIT // 2)

    # Process chapters in parallel
    results = []
    with ThreadPoolExecutor(max_workers=max_parallel) as executor:
        futures = {
            executor.submit(process_chapter, p, output_dir, args.voice, client, args.format): p
            for p in chapter_paths
        }
        for future in as_completed(futures):
            chapter_path = futures[future]
            try:
                result = future.result()
                results.append((chapter_path.name, result))
            except Exception as e:
                print(f"  [{chapter_path.stem}] FAILED: {e}", flush=True)
                results.append((chapter_path.name, None))

    # Summary
    print(f"\\n{'='*60}")
    print("BATCH COMPLETE")
    print(f"{'='*60}")
    succeeded = [(name, path) for name, path in results if path]
    failed = [name for name, path in results if not path]
    if succeeded:
        total_size = sum(path.stat().st_size for _, path in succeeded)
        print(f"  Generated: {len(succeeded)}/{len(results)} chapters")
        print(f"  Total size: {total_size / (1024*1024):.1f} MB")
    print(f"  Output dir: {output_dir}/")
    if failed:
        print(f"  Failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
`;
}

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
│   ├── generate_cover.py      # Gemini 3 Pro cover generation script
│   └── generate_audiobook.py  # Gemini Pro TTS audiobook generation script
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

## Audiobook Generation

Generate an audiobook using Gemini Pro TTS:

\\\`\\\`\\\`bash
# Single chapter
python3 scripts/generate_audiobook.py manuscript/chapter-01.md

# All chapters (parallel)
python3 scripts/generate_audiobook.py manuscript/chapter-*.md --parallel 3

# Custom voice and output format
python3 scripts/generate_audiobook.py manuscript/chapter-*.md -v Aoede -f mp3 -o audiobook/

# List available voices
python3 scripts/generate_audiobook.py --list-voices
\\\`\\\`\\\`

Requirements:
- **Environment variable**: \\\`NANOBANANA_GEMINI_API_KEY\\\` must be set
- **Dependencies**: \\\`pip install google-genai\\\` and \\\`ffmpeg\\\` (for MP3 output)
- **Rate limits**: Pro TTS free tier allows ~10 RPM / 50 RPD — a 5-chapter book uses ~10-15 calls
- Output goes to \\\`manuscript/audiobook/\\\` by default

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
