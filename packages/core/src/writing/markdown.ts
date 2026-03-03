import { validateWordCount } from './word-count.js';

export interface ParsedChapter {
  title: string;
  chapterNumber: number;
  sections: string[];
  wordCount: number;
  rawContent: string;
}

export function parseChapterMarkdown(content: string): ParsedChapter {
  const lines = content.split('\n');

  let title = '';
  let chapterNumber = 0;
  const sections: string[] = [];
  let currentSection: string[] = [];

  for (const line of lines) {
    const h1Match = /^#\s+Chapter\s+(\d+):\s+(.+)$/.exec(line);
    if (h1Match) {
      chapterNumber = parseInt(h1Match[1]!, 10);
      title = h1Match[2]!.trim();
      continue;
    }

    const h2Match = /^##\s+/.exec(line);
    if (h2Match) {
      if (currentSection.length > 0) {
        sections.push(currentSection.join('\n').trim());
        currentSection = [];
      }
      currentSection.push(line);
      continue;
    }

    currentSection.push(line);
  }

  if (currentSection.length > 0) {
    const sectionText = currentSection.join('\n').trim();
    if (sectionText.length > 0) {
      sections.push(sectionText);
    }
  }

  const { wordCount } = validateWordCount(content, { min: 0, max: Infinity });

  return {
    title,
    chapterNumber,
    sections,
    wordCount,
    rawContent: content,
  };
}

export function assembleManuscript(chapters: { chapterNumber: number; content: string }[]): string {
  return chapters
    .slice()
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
    .map((c) => c.content)
    .join('\n\n---\n\n');
}
