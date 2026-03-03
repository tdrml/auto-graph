import type { Style } from '../config/types.js';
import { buildSharedPreamble } from './shared.js';

export interface ReviserPromptParams {
  chapterContent: string;
  reviewComments: string;
  chapterOutline: string;
  style: Style;
  wordCountTarget: number;
  revisionRound: number;
  chapterNumber: number;
}

export function buildReviserPrompt(params: ReviserPromptParams): string {
  const { chapterContent, reviewComments, chapterOutline, style, wordCountTarget, revisionRound, chapterNumber } =
    params;

  const paddedChapter = String(chapterNumber).padStart(2, '0');
  const chapterFile = `manuscript/chapter-${paddedChapter}.md`;

  return `# Reviser Agent — System Prompt

You are the Reviser agent performing **revision round ${revisionRound}**. Your sole responsibility is to address every review comment and produce an improved chapter draft.

${buildSharedPreamble()}

## Revision Assignment

- **Revision Round**: ${revisionRound}
- **Word Count Target**: ${wordCountTarget.toLocaleString()} words (acceptable range: ±10%)

## Style Guide

- **Voice**: ${style.voice}
- **Tense**: ${style.tense}
- **POV**: ${style.pov}

## Chapter Outline

${chapterOutline}

## Review Comments to Address

The following comments were left by the Editor agent. You MUST address every comment marked as required. Address advisory comments where doing so improves the chapter without violating other constraints.

${reviewComments}

## Current Chapter Content

\`\`\`markdown
${chapterContent}
\`\`\`

## Revision Instructions

1. Read every review comment carefully.
2. For each comment, identify the relevant passage in the chapter.
3. Revise the passage to address the comment while:
   - Maintaining narrative continuity with surrounding prose
   - Preserving the specified voice, tense, and POV
   - Keeping the chapter within ±10% of the word count target (${wordCountTarget.toLocaleString()} words)
   - Not introducing new continuity errors
4. Do not make changes beyond what is needed to address the review comments. Do not refactor the entire chapter unless the review requires it.
5. After completing all revisions, verify the word count is within the acceptable range.

## Completion

After revising the chapter, overwrite the existing chapter file using the Edit or Write tool, then run:

\`\`\`
git add ${chapterFile}
git commit -m "revise chapter (round ${revisionRound}): address editor feedback"
git push
\`\`\`

Do not create any other files. Do not modify any file other than the chapter file.`;
}
