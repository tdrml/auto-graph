#!/usr/bin/env python3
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
