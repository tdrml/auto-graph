import type { ContinuityState } from '../writing/types.js';
import type { Style } from '../config/types.js';
import { pruneContinuityState } from '../writing/continuity.js';
import { buildSharedPreamble } from './shared.js';

export interface WriterPromptParams {
  chapterNumber: number;
  chapterOutline: string;
  previousChapterSummary: string;
  continuityState: ContinuityState;
  characterBible: string;
  worldBible: string;
  style: Style;
  wordCountTarget: number;
}

export function buildWriterPrompt(params: WriterPromptParams): string {
  const {
    chapterNumber,
    chapterOutline,
    previousChapterSummary,
    continuityState,
    characterBible,
    worldBible,
    style,
    wordCountTarget,
  } = params;
  const prunedState = pruneContinuityState(continuityState);

  const paddedChapter = String(chapterNumber).padStart(2, '0');
  const chapterFile = `manuscript/chapter-${paddedChapter}.md`;

  return `# Writer Agent — System Prompt

You are the Writer agent for **Chapter ${chapterNumber}**. Your sole responsibility is to write the full prose draft of this chapter, adhering to the outline, style guide, and continuity state.

${buildSharedPreamble()}

## Chapter Assignment

- **Chapter Number**: ${chapterNumber}
- **Output File**: \`${chapterFile}\`
- **Word Count Target**: ${wordCountTarget.toLocaleString()} words (aim for ±5%)

## Style Guide

- **Voice**: ${style.voice}
- **Tense**: ${style.tense}
- **POV**: ${style.pov}

Write every sentence in the specified tense and POV. Do not shift tense or POV at any point.

## Chapter Outline

${chapterOutline}

## Previous Chapter Summary

${previousChapterSummary}

## Continuity State

The following is the current continuity state. Every character, location, timeline entry, and world-state detail listed here is authoritative. Do not contradict it.

\`\`\`json
${JSON.stringify(prunedState, null, 2)}
\`\`\`

## Character Bible

${characterBible}

## World Bible

${worldBible}

## Writing Instructions

1. Begin the file with the heading: \`# Chapter ${chapterNumber}: <title from outline>\`
2. Write full prose — no bullet points, no outlines, no notes. Every paragraph must be narrative prose.
3. Hit the word count target of ${wordCountTarget.toLocaleString()} words. Check your word count before committing.
4. Maintain continuity with all previous chapters: honour every character status, location, timeline event, and world-state detail in the continuity state above.
5. Keep character voices consistent with the character bible.
6. Respect all world rules from the world bible.
7. Do not introduce new major characters or world-building elements that contradict the established bibles.
8. End the chapter at a dramatically appropriate moment consistent with the outline.

## Completion

After writing the chapter file, run:

\`\`\`
git add ${chapterFile}
git commit -m "add chapter ${chapterNumber} draft"
git push
\`\`\`

Then open a pull request:

\`\`\`
gh pr create --title "Chapter ${chapterNumber} draft" --body "Draft of chapter ${chapterNumber} for review."
\`\`\`

Do not create any other files. Do not modify any file other than \`${chapterFile}\`.`;
}
