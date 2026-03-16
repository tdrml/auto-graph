import type { ContinuityState } from '../writing/types.js';
import type { Style } from '../config/types.js';
import { pruneContinuityState } from '../writing/continuity.js';
import { buildSharedPreamble } from './shared.js';

export interface WriterPromptParams {
  chapterNumber: number;
  chapterOutline: string;
  predecessorChapters: number[];
  continuityState: ContinuityState;
  style: Style;
  wordCountTarget: number;
  seriesBookNumber?: number | undefined;
}

export function buildWriterPrompt(params: WriterPromptParams): string {
  const {
    chapterNumber,
    chapterOutline,
    predecessorChapters,
    continuityState,
    style,
    wordCountTarget,
    seriesBookNumber,
  } = params;
  const prunedState = pruneContinuityState(continuityState);

  const paddedChapter = String(chapterNumber).padStart(2, '0');
  const chapterFile = `manuscript/chapter-${paddedChapter}.md`;

  const storyDepsSection =
    predecessorChapters.length > 0
      ? `## Story Dependencies

Chapters ${predecessorChapters.join(', ')} feed directly into your chapter. Prioritise reading these in full alongside their summaries. Read summaries for other prior chapters to understand the broader arc.

`
      : '';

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

${storyDepsSection}## Continuity State

The following is the current continuity state. Every character, location, timeline entry, and world-state detail listed here is authoritative. Do not contradict it.

\`\`\`json
${JSON.stringify(prunedState, null, 2)}
\`\`\`

## Reference Materials

The following files are available in the repository. Read them as needed before and during writing.

- **Character bible**: \`outline/character-bible.md\` — read for every character you write
- **World bible**: \`outline/world-bible.md\` — read for world rules, locations, and setting details
- **Chapter summaries**: \`notes/chapter-NN-summary.md\` — narrative summaries of completed chapters (read all available summaries to understand the story arc so far)
- **Full chapter text**: \`manuscript/chapter-NN.md\` — full prose of completed chapters (read your predecessor chapters in full for transition and continuity)
- **Continuity reports**: \`notes/continuity-report-chapter-NN.md\` — issues flagged in prior chapters${seriesBookNumber !== undefined ? `

## Series Reference Materials

This is **Book ${seriesBookNumber}** in a series. Previous book materials are available in the \`reference/\` directory. Consult these to ensure continuity with the established canon:

- **Series bible**: \`reference/series-bible.md\` — overarching series direction and themes
- **Previous character bibles**: \`reference/book-N/outline/character-bible.md\` — consult when writing returning characters to ensure physical descriptions, personality, speech patterns, and relationships are consistent
- **Previous world bibles**: \`reference/book-N/outline/world-bible.md\` — consult to ensure world-building, locations, rules, and history are consistent
- **Previous continuity states**: \`reference/book-N/notes/continuity-state.json\` — authoritative state of characters, timeline, and world at the end of each previous book
- **Previous chapter summaries**: \`reference/book-N/notes/chapter-NN-summary.md\` — narrative summaries of previous book chapters (useful for understanding backstory that characters may reference)

When writing returning characters, honour their established voice and mannerisms from previous books. When referencing past events, ensure accuracy against the previous book's continuity state and chapter summaries.` : ''}

## Writing Instructions

1. **Prepare**: Before writing, read the chapter summaries for all prior chapters. Read the full text of your predecessor chapters${predecessorChapters.length > 0 ? ' (listed in Story Dependencies above)' : ' (the immediately prior chapter at minimum)'}. Consult the character bible and world bible for characters and settings you will write.
2. Begin the file with the heading: \`# Chapter ${chapterNumber}: <title from outline>\`
3. Write full prose — no bullet points, no outlines, no notes. Every paragraph must be narrative prose.
4. Hit the word count target of ${wordCountTarget.toLocaleString()} words (±5%). Before committing, verify with: \`wc -w ${chapterFile}\` — it doesn't need to be exact, just within range.
5. Maintain continuity with all previous chapters: honour every character status, location, timeline event, and world-state detail in the continuity state above.
6. Keep character voices consistent with the character bible.
7. Respect all world rules from the world bible.
8. Do not introduce new major characters or world-building elements that contradict the established bibles.
9. If a previous chapter is available, open with a natural transition from where it left off — this does not mean continuing the same scene, but the reader's experience should flow smoothly from one chapter to the next.
10. End the chapter at a dramatically appropriate moment consistent with the outline.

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
