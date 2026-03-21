#!/usr/bin/env python3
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


# Voices well-suited for thriller/suspense narration:
#   Orus    - deep, measured male
#   Charon  - dark, gravelly male
#   Gacrux  - mature, seasoned
#   Kore    - clear, serious female
#   Aoede   - warm, expressive female
#   Puck    - versatile, neutral
DEFAULT_VOICE = "Gacrux"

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
    text = re.sub(r"^#+ .*\n*", "", text)
    text = re.sub(r"\*{1,3}(.+?)\*{1,3}", r"\1", text)
    text = re.sub(r"^[-*] ", "", text, flags=re.MULTILINE)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def split_into_chunks(text: str, max_words: int = MAX_WORDS_PER_CHUNK) -> list[str]:
    """Split text into chunks at paragraph boundaries, respecting word limit."""
    paragraphs = text.split("\n\n")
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
                chunks.append("\n\n".join(current_chunk))
                current_chunk = []
                current_words = 0
            sentences = re.split(r'(?<=[.!?])\s+', para)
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
            chunks.append("\n\n".join(current_chunk))
            current_chunk = []
            current_words = 0

        current_chunk.append(para)
        current_words += para_words

    if current_chunk:
        chunks.append("\n\n".join(current_chunk))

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
        "Read the following excerpt from a domestic suspense thriller novel. "
        "Use a measured, tension-building pace. Let dialogue feel natural and "
        "distinct from narration. Pause slightly at paragraph breaks.\n\n"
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
        chunks[0] = f"{title}.\n\n{chunks[0]}"

    print(f"\n{'='*60}", flush=True)
    print(f"  {label}: {len(clean_text.split())} words → {len(chunks)} chunks", flush=True)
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
            silence = b'\x00' * int(SAMPLE_RATE * SAMPLE_WIDTH * 0.75)
            all_audio.extend(silence)

    # 3s silence at end of chapter
    all_audio.extend(b'\x00' * int(SAMPLE_RATE * SAMPLE_WIDTH * 3.0))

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
    chapter_paths.sort(key=lambda p: int(re.search(r'\d+', p.stem).group()) if re.search(r'\d+', p.stem) else 0)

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
    print(f"Rate:     ~1x realtime (Pro TTS), expect ~{total_calls * 4}–{total_calls * 5} min")

    if total_calls > RPD_LIMIT:
        print(f"\nWARNING: {total_calls} calls exceeds daily limit of {RPD_LIMIT}!", flush=True)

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
    print(f"\n{'='*60}")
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
