# Cover Design Guide

Generate a publish-ready book cover image with title and author text overlay using AI image generation and ImageMagick. The output meets Amazon KDP specifications (1600x2560px, 10:16 aspect ratio).

## Prerequisites

- Google Gemini API key — already configured in this WSL environment as `$NANOBANANA_GEMINI_API_KEY`
- Python 3 with Pillow (`pip install Pillow`)
- ImageMagick (`sudo apt install imagemagick`)
- Fonts downloaded to a local directory (see [Fonts](#fonts) below)

## Step 1: Generate the Base Image

Use Google Gemini's image generation model to produce a high-resolution base image with no text.

### API Call

```bash
curl -s -X POST \
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image-preview:generateContent?key=$NANOBANANA_GEMINI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "contents": [{"parts": [{"text": "YOUR_PROMPT_HERE"}]}],
    "generationConfig": {
      "responseModalities": ["TEXT", "IMAGE"],
      "imageConfig": {
        "imageSize": "4K",
        "aspectRatio": "9:16"
      }
    }
  }' | python3 -c "
import sys, json, base64
resp = json.load(sys.stdin)
for part in resp['candidates'][0]['content']['parts']:
    if 'inlineData' in part:
        with open('cover_raw.jpg', 'wb') as f:
            f.write(base64.b64decode(part['inlineData']['data']))
        print('Saved cover_raw.jpg')
"
```

### Prompt Guidelines

- Request **9:16 portrait aspect ratio** explicitly in the prompt
- End every prompt with: `Do not include any text, letters, words, or typography on the image.` — AI image generators often add garbled text unprompted
- Describe the scene cinematically: color palette, lighting, camera angle, atmosphere
- Reference the book's genre and mood (e.g. "psychological thriller — moody, high contrast, unsettling")
- Be specific about composition, leaving space at the top for the title and bottom for the author name

### Example Prompt Structure

```
Generate an image in 9:16 portrait aspect ratio. [Scene description with
setting, subjects, lighting, and atmospheric details]. The color palette is
[dominant colors] with [accent details]. [Camera/lens description, mood].
This is a [genre] book cover — [mood adjectives]. Do not include any text,
letters, words, or typography on the image.
```

## Step 2: Crop and Resize for KDP

The raw image comes back at 9:16 but KDP's ideal ratio is 10:16 (1600x2560px). Crop and resize with Pillow:

```python
from PIL import Image

img = Image.open("cover_raw.jpg")
w, h = img.size

# Crop from 9:16 to 10:16 by trimming height
target_h = int(w * 16 / 10)
if target_h < h:
    top = (h - target_h) // 2
    img = img.crop((0, top, w, top + target_h))

# Resize to KDP dimensions
img = img.resize((1600, 2560), Image.LANCZOS)
img.save("cover.jpg", quality=92)
print(f"Saved cover.jpg at {img.size}")
```

## Step 3: Add Title and Author Text

Use ImageMagick to composite text onto the cover. This approach uses transparent overlay canvases with drop shadows for legibility on any background.

### Fonts

Download fonts before running the overlay command. [Oswald](https://fonts.google.com/specimen/Oswald) (condensed, bold) is a strong default for thriller and genre fiction covers. Other good options: Bebas Neue, Montserrat, Playfair Display.

```bash
mkdir -p /tmp/fonts
# Oswald Bold (title)
curl -sL -o /tmp/fonts/Oswald-Bold.ttf \
  "https://fonts.gstatic.com/s/oswald/v57/TK3_WkUHHAIjg75cFRf3bXL8LICs1xZogUE.ttf"
# Oswald Light (author name)
curl -sL -o /tmp/fonts/Oswald-Light.ttf \
  "https://fonts.gstatic.com/s/oswald/v57/TK3_WkUHHAIjg75cFRf3bXL8LICs169vgUE.ttf"
```

### ImageMagick Command

```bash
convert cover.jpg \
  -gravity North \
  \( -size 1600x500 xc:none \
     -font /tmp/fonts/Oswald-Bold.ttf -pointsize 180 \
     -fill "rgba(0,0,0,0.6)" -annotate +4+4 "TITLE LINE 1" \
     -fill white -annotate +0+0 "TITLE LINE 1" \
     -font /tmp/fonts/Oswald-Bold.ttf -pointsize 180 \
     -fill "rgba(0,0,0,0.6)" -annotate +4+204 "TITLE LINE 2" \
     -fill white -annotate +0+200 "TITLE LINE 2" \
  \) -geometry +0+100 -composite \
  \
  -gravity South \
  \( -size 1600x120 xc:none \
     -fill "rgba(255,255,255,0.4)" \
     -draw "line 530,0 1070,0" \
     -font /tmp/fonts/Oswald-Light.ttf -pointsize 56 \
     -fill "rgba(0,0,0,0.5)" -annotate +2+22 "AUTHOR   NAME" \
     -fill white -annotate +0+20 "AUTHOR   NAME" \
  \) -geometry +0+100 -composite \
  \
  cover_final.jpg
```

### How the Overlay Works

**Title (top):**
- A 1600x500 transparent canvas is composited at gravity North (top-center), offset 100px down
- Each text line is drawn twice: first as a dark semi-transparent shadow (+4px offset), then as white on top
- Pointsize 180 works for short titles (1-3 words per line). Reduce to 140-160 for longer titles
- Multi-line titles: increment the y-offset by ~200px per line

**Author name (bottom):**
- A 1600x120 transparent canvas at gravity South (bottom-center), offset 100px up
- A thin decorative line is drawn above the name for visual separation
- Pointsize 56 for the author name. Use triple spaces between first and last name for a letterspaced look
- Same shadow technique as the title, with a lighter shadow

### Adapting the Template

| Parameter | What to change | Notes |
|---|---|---|
| `-pointsize` | Font size | Scale down for longer titles. Preview at actual size. |
| `+0+100` (geometry) | Vertical offset from edge | Increase to push text further from the edge |
| `+4+204` / `+0+200` | Second line position | Adjust vertical spacing between title lines |
| `-fill white` | Text color | Use `"rgba(255,255,255,0.9)"` for slightly muted text |
| Shadow opacity | `rgba(0,0,0,0.6)` | Increase for busy backgrounds, decrease for dark backgrounds |
| `line 530,0 1070,0` | Decorative line width | Adjust x-coordinates to match author name width |
| Font files | Swap fonts | Use any `.ttf` file. Avoid variable font formats (Pillow can't load them, and some ImageMagick builds struggle too) |

## Step 4: Verify

```bash
identify cover_final.jpg
# Should output: cover_final.jpg JPEG 1600x2560 ...
```

Open the image and check:
- Title is readable against the background
- Author name is legible at thumbnail size (Amazon shows covers small)
- No text is too close to the edges (KDP trims ~0.125" on print covers)
- The overall composition reads well at both full size and thumbnail

## Automation Notes

To integrate cover generation into the auto-graph pipeline:

1. Store the Gemini API key in AWS Secrets Manager alongside other pipeline secrets
2. Add a `cover-generate` step after `bootstrap-repo` (or as a manual trigger)
3. The image generation prompt can be derived from the kickoff YAML's `premise`, `genre`, and `style` fields
4. Font files should be baked into the worker Docker image rather than downloaded at runtime
5. Extend the kickoff YAML with cover configuration:

```yaml
publishing:
  coverPrompt: "Optional custom prompt override"
  titleFont: "Oswald-Bold"      # font name from bundled fonts
  authorFont: "Oswald-Light"
  titleSize: 180
  authorSize: 56
```
