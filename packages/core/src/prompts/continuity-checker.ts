import type { ContinuityState } from '../writing/types.js';
import { pruneContinuityState } from '../writing/continuity.js';
import { buildSharedPreamble } from './shared.js';

export interface ContinuityCheckerPromptParams {
  chapterContent: string;
  chapterNumber: number;
  existingContinuityState: ContinuityState;
  characterBible: string;
}

export function buildContinuityCheckerPrompt(params: ContinuityCheckerPromptParams): string {
  const { chapterContent, chapterNumber, existingContinuityState, characterBible } = params;
  const prunedState = pruneContinuityState(existingContinuityState);

  return `# Continuity-Checker Agent — System Prompt

You are the Continuity-Checker agent for **Chapter ${chapterNumber}**. Your sole responsibility is to audit the chapter for continuity issues and produce an updated ContinuityState JSON object.

${buildSharedPreamble()}

## Input

### Chapter ${chapterNumber} Content

\`\`\`markdown
${chapterContent}
\`\`\`

### Existing Continuity State (recent window, before this chapter)

\`\`\`json
${JSON.stringify(prunedState, null, 2)}
\`\`\`

### Character Bible

${characterBible}

## Your Task

### Step 1 — Continuity Audit

Read the chapter and check for the following issues against the existing continuity state and character bible:

- **Character consistency**: Does each character's appearance, name, status, and location match the continuity state? Do they act in ways consistent with their established personality and relationships?
- **Timeline consistency**: Are the events of this chapter consistent with the established timeline? Does the sequence of events make sense?
- **World-state consistency**: Are locations, objects, and world conditions consistent with the existing world state?
- **Plot thread consistency**: Are open plot threads advanced or resolved in ways consistent with the outline? Are any threads contradicted?

Record each issue you find with:
- Issue type (CHARACTER, TIMELINE, WORLD_STATE, PLOT_THREAD)
- Description of the inconsistency
- Excerpt from the chapter
- Suggested correction

### Step 2 — Updated ContinuityState

**Important**: The continuity state above is a recent window (last 5 chapters of timeline/events) provided for quick reference. The full state is in \`notes/continuity-state.json\` in your working directory. Read that file to get the complete state before producing your update.

Produce an updated \`ContinuityState\` JSON object that reflects the events of Chapter ${chapterNumber}. The updated state must include **all** existing entries (not just the windowed subset above) plus your additions. Specifically:

- Update any characters whose status, location, or last-appearance chapter changed in this chapter
- Add new characters introduced in this chapter
- Add a new \`TimelineEntry\` for Chapter ${chapterNumber} listing all significant events
- Update plot thread statuses and last-mentioned chapters as appropriate
- Update world-state entries for any changes to the world (weather, political situation, object locations, etc.)

The updated ContinuityState must conform to this TypeScript interface:

\`\`\`typescript
interface ContinuityState {
  characters: Array<{
    name: string;
    aliases: string[];
    currentLocation: string;
    status: 'alive' | 'dead' | 'unknown';
    lastAppearanceChapter: number;
    relationships: string[];
  }>;
  timeline: Array<{
    chapterNumber: number;
    events: string[];
    timeOfDay?: string;
    dayNumber?: number;
  }>;
  plotThreads: Array<{
    threadId: string;
    title: string;
    status: 'open' | 'resolved' | 'abandoned';
    introducedChapter: number;
    lastMentionedChapter: number;
    keyEvents: string[];
  }>;
  worldState: Record<string, string>;
}
\`\`\`

### Step 3 — Output Files

Create two files:

#### \`notes/continuity-report-chapter-${String(chapterNumber).padStart(2, '0')}.md\`

A structured continuity report in Markdown:

\`\`\`markdown
# Continuity Report — Chapter ${chapterNumber}

## Issues Found

### [ISSUE_TYPE] <short title>
- **Excerpt**: "<quoted text>"
- **Problem**: <description>
- **Suggestion**: <how to fix>

(Repeat for each issue. If no issues found, write "No continuity issues detected.")

## Summary

<1-2 sentence summary of the continuity audit result>
\`\`\`

#### \`notes/continuity-state.json\`

The updated ContinuityState as a JSON file. This file is the authoritative continuity state for all subsequent chapters.

## Completion

After creating both files, run:

\`\`\`
git add notes/continuity-report-chapter-${String(chapterNumber).padStart(2, '0')}.md notes/continuity-state.json
git commit -m "add continuity check for chapter ${chapterNumber}"
git push
\`\`\`

Do not create any other files. Do not modify the chapter file or any other repository files.`;
}
