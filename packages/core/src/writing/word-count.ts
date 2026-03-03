function stripMarkdown(text: string): string {
  return (
    text
      // Remove images: ![alt](url)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      // Remove links: [text](url) — keep the link text
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      // Remove headings: # Heading
      .replace(/^#{1,6}\s+/gm, '')
      // Remove bold/italic: **text**, *text*, __text__, _text_
      .replace(/(\*{1,3}|_{1,3})([^*_]+)\1/g, '$2')
      // Remove inline code: `code`
      .replace(/`[^`]+`/g, '')
      // Remove horizontal rules
      .replace(/^[-*_]{3,}\s*$/gm, '')
      // Remove blockquote markers
      .replace(/^>\s*/gm, '')
  );
}

export function validateWordCount(
  text: string,
  target: { min: number; max: number },
): { valid: boolean; wordCount: number; deviation: number } {
  const stripped = stripMarkdown(text);
  const words = stripped.split(/\s+/).filter((w) => w.length > 0);
  const wordCount = words.length;

  let deviation = 0;
  if (wordCount < target.min) {
    deviation = wordCount - target.min;
  } else if (wordCount > target.max) {
    deviation = wordCount - target.max;
  }

  const valid = wordCount >= target.min && wordCount <= target.max;
  return { valid, wordCount, deviation };
}
