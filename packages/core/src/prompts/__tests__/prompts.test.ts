import { describe, it, expect } from 'vitest';
import { buildOutlinerPrompt } from '../outliner.js';
import { buildPlannerPrompt } from '../planner.js';
import { buildWriterPrompt } from '../writer.js';
import { buildEditorPrompt } from '../editor.js';
import { buildReviserPrompt } from '../reviser.js';
import { buildContinuityCheckerPrompt } from '../continuity-checker.js';
import { buildAuditorPrompt } from '../auditor.js';
import { buildContinuityFixerPrompt } from '../continuity-fixer.js';
import { buildSharedPreamble, GUARD_RAILS, CLI_INSTRUCTIONS, REPO_CONVENTIONS } from '../shared.js';
import { ProjectType } from '../../config/schemas.js';
import type { ContinuityState } from '../../writing/types.js';
import type { Style, SeriesConfig } from '../../config/types.js';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const testStyle: Style = {
  voice: 'literary',
  tense: 'past',
  pov: 'third-limited',
};

const baseContinuityState: ContinuityState = {
  characters: [
    {
      name: 'Alice',
      aliases: ['Al'],
      currentLocation: 'Forest',
      status: 'alive',
      lastAppearanceChapter: 1,
      relationships: ['Bob'],
    },
  ],
  timeline: [{ chapterNumber: 1, events: ['Alice enters the forest'] }],
  plotThreads: [
    {
      threadId: 'thread-1',
      title: 'The Quest',
      status: 'open',
      introducedChapter: 1,
      lastMentionedChapter: 1,
      keyEvents: ['Quest begins'],
    },
  ],
  worldState: { weather: 'overcast' },
};

// ---------------------------------------------------------------------------
// shared.ts
// ---------------------------------------------------------------------------

describe('buildSharedPreamble', () => {
  it('returns a non-empty string', () => {
    const result = buildSharedPreamble();
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes guard rails section', () => {
    const result = buildSharedPreamble();
    expect(result).toContain('Guard Rails');
  });

  it('includes CLI instructions section', () => {
    const result = buildSharedPreamble();
    expect(result).toContain('Claude Code CLI');
  });

  it('includes repo conventions section', () => {
    const result = buildSharedPreamble();
    expect(result).toContain('Repository Conventions');
  });

  it('GUARD_RAILS export contains prose-files-only constraint', () => {
    expect(GUARD_RAILS).toContain('manuscript/');
    expect(GUARD_RAILS).toContain('outline/');
    expect(GUARD_RAILS).toContain('notes/');
  });

  it('CLI_INSTRUCTIONS export mentions git workflow', () => {
    expect(CLI_INSTRUCTIONS).toContain('git add');
    expect(CLI_INSTRUCTIONS).toContain('commit');
    expect(CLI_INSTRUCTIONS).toContain('push');
  });

  it('REPO_CONVENTIONS export mentions chapter file path convention', () => {
    expect(REPO_CONVENTIONS).toContain('manuscript/chapter-NN.md');
  });
});

// ---------------------------------------------------------------------------
// buildOutlinerPrompt
// ---------------------------------------------------------------------------

describe('buildOutlinerPrompt', () => {
  const params = {
    title: 'The Lost City',
    premise: 'An archaeologist discovers a hidden civilisation beneath the Sahara.',
    genre: 'Adventure',
    projectType: ProjectType.NOVEL,
    targetWordCount: 80000,
    chapterCount: 20,
    style: testStyle,
  };

  it('returns a non-empty string', () => {
    const result = buildOutlinerPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the project title', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('The Lost City');
  });

  it('includes the premise', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('An archaeologist discovers a hidden civilisation beneath the Sahara.');
  });

  it('includes the genre', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('Adventure');
  });

  it('includes the target word count', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('80,000');
  });

  it('includes the chapter count', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('20');
  });

  it('includes style voice, tense, and POV', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('literary');
    expect(result).toContain('past');
    expect(result).toContain('third-limited');
  });

  it('references outline/master-outline.md', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('outline/master-outline.md');
  });

  it('references outline/character-bible.md', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('outline/character-bible.md');
  });

  it('references outline/world-bible.md', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('outline/world-bible.md');
  });

  it('references notes/research-notes.md', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('notes/research-notes.md');
  });

  it('includes shared guard rails', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('includes shared CLI instructions', () => {
    const result = buildOutlinerPrompt(params);
    expect(result).toContain('Claude Code CLI');
  });
});

// ---------------------------------------------------------------------------
// buildPlannerPrompt
// ---------------------------------------------------------------------------

describe('buildPlannerPrompt', () => {
  const params: Parameters<typeof buildPlannerPrompt>[0] = {
    chapterCount: 10,
  };

  it('returns a non-empty string', () => {
    const result = buildPlannerPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the chapter count', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('10');
  });

  it('instructs JSON task graph output', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('task-graph.json');
    expect(result).toContain('"nodes"');
    expect(result).toContain('"batches"');
  });

  it('includes dependency instructions', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('dependencies');
  });

  it('includes batch assignment instructions', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('batchId');
    expect(result).toContain('parallel');
  });

  it('references the master outline file', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('outline/master-outline.md');
  });

  it('references the character bible file', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('outline/character-bible.md');
  });

  it('references the world bible file', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('outline/world-bible.md');
  });

  it('includes shared guard rails', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('includes shared CLI instructions', () => {
    const result = buildPlannerPrompt(params);
    expect(result).toContain('Claude Code CLI');
  });
});

// ---------------------------------------------------------------------------
// buildWriterPrompt
// ---------------------------------------------------------------------------

describe('buildWriterPrompt', () => {
  const params: Parameters<typeof buildWriterPrompt>[0] = {
    chapterNumber: 5,
    chapterOutline: '## Chapter 5: The Descent\n\nAlice descends into the underground city.',
    predecessorChapters: [3, 4],
    continuityState: baseContinuityState,
    style: testStyle,
    wordCountTarget: 4000,
  };

  it('returns a non-empty string', () => {
    const result = buildWriterPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the chapter number', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('Chapter 5');
  });

  it('includes the correct zero-padded chapter file path', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('manuscript/chapter-05.md');
  });

  it('includes the word count target', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('4,000');
  });

  it('includes the style voice, tense, and POV', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('literary');
    expect(result).toContain('past');
    expect(result).toContain('third-limited');
  });

  it('includes the chapter outline', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('Alice descends into the underground city.');
  });

  it('includes the continuity state as JSON', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('"characters"');
    expect(result).toContain('"timeline"');
    expect(result).toContain('"plotThreads"');
    expect(result).toContain('"worldState"');
  });

  it('includes story dependencies section with predecessor chapters', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('Story Dependencies');
    expect(result).toContain('Chapters 3, 4');
  });

  it('omits story dependencies section when no predecessors', () => {
    const result = buildWriterPrompt({ ...params, predecessorChapters: [] });
    expect(result).not.toContain('## Story Dependencies');
  });

  it('references character bible, world bible, and summary files', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('outline/character-bible.md');
    expect(result).toContain('outline/world-bible.md');
    expect(result).toContain('notes/chapter-NN-summary.md');
    expect(result).toContain('manuscript/chapter-NN.md');
  });

  it('instructs agent to read summaries and predecessors before writing', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('read the chapter summaries');
    expect(result).toContain('predecessor chapters');
  });

  it('instructs PR creation via gh CLI', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('gh pr create');
  });

  it('includes shared guard rails', () => {
    const result = buildWriterPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('handles double-digit chapter numbers correctly', () => {
    const result = buildWriterPrompt({ ...params, chapterNumber: 12 });
    expect(result).toContain('manuscript/chapter-12.md');
    expect(result).toContain('Chapter 12');
  });
});

// ---------------------------------------------------------------------------
// buildEditorPrompt
// ---------------------------------------------------------------------------

describe('buildEditorPrompt', () => {
  const params: Parameters<typeof buildEditorPrompt>[0] = {
    chapterNumber: 5,
    style: testStyle,
    wordCountTarget: 4000,
    continuityState: baseContinuityState,
    prNumber: 42,
  };

  it('returns a non-empty string', () => {
    const result = buildEditorPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the word count target', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('4,000');
  });

  it('includes the style voice, tense, and POV', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('literary');
    expect(result).toContain('past');
    expect(result).toContain('third-limited');
  });

  it('references the chapter file to review', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('manuscript/chapter-05.md');
  });

  it('references the master outline file', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('outline/master-outline.md');
  });

  it('references the character bible file', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('outline/character-bible.md');
  });

  it('references the world bible file', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('outline/world-bible.md');
  });

  it('includes the continuity state as JSON', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('"characters"');
    expect(result).toContain('"worldState"');
  });

  it('specifies APPROVE verdict format', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('APPROVE');
  });

  it('specifies REQUEST_CHANGES verdict format', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('REQUEST_CHANGES');
  });

  it('includes structured review categories', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('PLOT');
    expect(result).toContain('CHARACTER');
    expect(result).toContain('PACING');
    expect(result).toContain('WORD_COUNT');
    expect(result).toContain('STYLE');
    expect(result).toContain('PROSE');
    expect(result).toContain('CONTINUITY');
  });

  it('instructs posting individual findings via gh pr comment', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('gh pr comment');
  });

  it('instructs posting verdict via gh pr review', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('gh pr review 42 --approve');
    expect(result).toContain('gh pr review 42 --request-changes');
  });

  it('interpolates the pr number into gh CLI instructions', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('gh pr comment 42');
    expect(result).toContain('gh pr review 42');
    expect(result).not.toContain('<PR_NUMBER>');
  });

  it('handles double-digit chapter numbers correctly', () => {
    const result = buildEditorPrompt({ ...params, chapterNumber: 12 });
    expect(result).toContain('manuscript/chapter-12.md');
  });

  it('includes shared guard rails', () => {
    const result = buildEditorPrompt(params);
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildReviserPrompt
// ---------------------------------------------------------------------------

describe('buildReviserPrompt', () => {
  const params: Parameters<typeof buildReviserPrompt>[0] = {
    reviewComments:
      '**[PACING]** The opening scene is too rushed.\n\n**[STYLE]** Tense shift on paragraph 3.',
    style: testStyle,
    wordCountTarget: 4000,
    revisionRound: 2,
    chapterNumber: 5,
  };

  it('returns a non-empty string', () => {
    const result = buildReviserPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the revision round number', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('round 2');
    expect(result).toContain('revision round 2');
  });

  it('includes the word count target', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('4,000');
  });

  it('includes the style voice, tense, and POV', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('literary');
    expect(result).toContain('past');
    expect(result).toContain('third-limited');
  });

  it('includes the review comments', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('The opening scene is too rushed.');
    expect(result).toContain('Tense shift on paragraph 3.');
  });

  it('references the chapter file to revise', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('manuscript/chapter-05.md');
  });

  it('references the master outline file', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('outline/master-outline.md');
  });

  it('references the character bible file', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('outline/character-bible.md');
  });

  it('references the world bible file', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('outline/world-bible.md');
  });

  it('includes commit message referencing revision round', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('round 2');
  });

  it('includes the zero-padded chapter file path in git instructions', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('manuscript/chapter-05.md');
    expect(result).not.toContain('<chapter-file>');
  });

  it('handles double-digit chapter numbers correctly', () => {
    const result = buildReviserPrompt({ ...params, chapterNumber: 12 });
    expect(result).toContain('manuscript/chapter-12.md');
  });

  it('includes shared guard rails', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('includes shared CLI instructions', () => {
    const result = buildReviserPrompt(params);
    expect(result).toContain('Claude Code CLI');
  });
});

// ---------------------------------------------------------------------------
// buildContinuityCheckerPrompt
// ---------------------------------------------------------------------------

describe('buildContinuityCheckerPrompt', () => {
  const params: Parameters<typeof buildContinuityCheckerPrompt>[0] = {
    chapterNumber: 3,
    existingContinuityState: baseContinuityState,
  };

  it('returns a non-empty string', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the chapter number', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('Chapter 3');
  });

  it('references the chapter file to audit', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('manuscript/chapter-03.md');
  });

  it('references the character bible file', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('outline/character-bible.md');
  });

  it('references the world bible file', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('outline/world-bible.md');
  });

  it('references the master outline file', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('outline/master-outline.md');
  });

  it('includes pruned continuity state snapshot for context', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('"characters"');
    expect(result).toContain('recent window');
  });

  it('instructs CC to produce a delta file, not the full state', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('continuity-delta.json');
    expect(result).toContain('Do not modify');
    expect(result).toContain('continuity-state.json');
  });

  it('instructs ContinuityState JSON output', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('ContinuityState');
    expect(result).toContain('continuity-state.json');
  });

  it('references zero-padded continuity report file', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('continuity-report-chapter-03.md');
  });

  it('includes audit categories', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('CHARACTER');
    expect(result).toContain('TIMELINE');
    expect(result).toContain('WORLD_STATE');
    expect(result).toContain('PLOT_THREAD');
  });

  it('includes the ContinuityDelta TypeScript interface', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('interface ContinuityDelta');
    expect(result).toContain("'alive' | 'dead' | 'unknown'");
    expect(result).toContain("'open' | 'resolved' | 'abandoned'");
  });

  it('includes shared guard rails', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('handles single-digit chapter numbers with zero-padding in file paths', () => {
    const result = buildContinuityCheckerPrompt({ ...params, chapterNumber: 7 });
    expect(result).toContain('continuity-report-chapter-07.md');
  });

  it('handles double-digit chapter numbers correctly', () => {
    const result = buildContinuityCheckerPrompt({ ...params, chapterNumber: 15 });
    expect(result).toContain('continuity-report-chapter-15.md');
    expect(result).toContain('Chapter 15');
  });

  it('instructs creation of a chapter summary file', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('notes/chapter-03-summary.md');
  });

  it('includes summary writing guidelines', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('narrative summary');
    expect(result).toContain('200');
    expect(result).toContain('300');
  });

  it('includes summary file in git add command', () => {
    const result = buildContinuityCheckerPrompt(params);
    expect(result).toContain('git add notes/continuity-report-chapter-03.md notes/continuity-delta.json notes/chapter-03-summary.md');
  });
});

// ---------------------------------------------------------------------------
// buildAuditorPrompt
// ---------------------------------------------------------------------------

describe('buildAuditorPrompt', () => {
  const params: Parameters<typeof buildAuditorPrompt>[0] = {
    chapterCount: 80,
    repoName: 'the-dark-tower',
  };

  it('returns a non-empty string', () => {
    const result = buildAuditorPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the chapter count', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('80');
  });

  it('includes the repo name', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('the-dark-tower');
  });

  it('includes issue categories', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('CONTRADICTION');
    expect(result).toContain('UNRESOLVED_THREAD');
    expect(result).toContain('TIMELINE_ERROR');
    expect(result).toContain('CHARACTER_INCONSISTENCY');
    expect(result).toContain('LOCATION_ERROR');
  });

  it('references the world state file', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('world-state.json');
  });

  it('references the audit report file', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('continuity-audit-report.md');
  });

  it('references the audit workspace directory', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('notes/audit-workspace');
  });

  it('instructs sequential chapter processing', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('sequentially');
  });

  it('instructs not to modify manuscript files', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('not');
    expect(result).toContain('modify');
    expect(result).toContain('manuscript');
  });

  it('includes shared guard rails', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('includes shared CLI instructions', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('Claude Code CLI');
  });

  it('instructs gh issue creation when issues are found', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('gh issue create');
    expect(result).toContain('continuity-audit');
  });

  it('instructs skipping issue creation when no issues found', () => {
    const result = buildAuditorPrompt(params);
    expect(result).toContain('**zero** issues');
    expect(result).toContain('skip issue creation');
  });
});

// ---------------------------------------------------------------------------
// Series support across all prompts
// ---------------------------------------------------------------------------

const testSeriesConfig: SeriesConfig = {
  bookNumber: 2,
  previousBooks: [{ repo: 'tdrml/the-house-knows' }],
  seriesBible:
    'This is a duology exploring themes of memory and identity. Book 2 focuses on consequences.',
};

describe('buildOutlinerPrompt — series support', () => {
  const baseParams = {
    title: 'The House Remembers',
    premise: 'Six months later, the house starts manifesting future memories.',
    genre: 'Horror',
    projectType: ProjectType.NOVEL,
    targetWordCount: 85000,
    chapterCount: 22,
    style: testStyle,
  };

  it('includes series context section when series config is provided', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('Series Context');
    expect(result).toContain('Book 2');
  });

  it('does not include series context when series config is absent', () => {
    const result = buildOutlinerPrompt(baseParams);
    expect(result).not.toContain('Series Context');
    expect(result).not.toContain('reference/');
  });

  it('embeds the series bible text', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('duology exploring themes of memory and identity');
  });

  it('references previous book reference directory paths', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('reference/book-N/outline/character-bible.md');
    expect(result).toContain('reference/book-N/outline/world-bible.md');
    expect(result).toContain('reference/book-N/outline/master-outline.md');
    expect(result).toContain('reference/book-N/notes/continuity-state.json');
    expect(result).toContain('reference/book-N/notes/chapter-NN-summary.md');
    expect(result).toContain('reference/series-bible.md');
  });

  it('includes required reading instructions', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('Required Reading Before Outlining');
    expect(result).toContain('Read everything before you begin outlining');
  });

  it('includes series continuity requirements for character bible', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('[RETURNING]');
    expect(result).toContain('[NEW]');
  });

  it('includes series continuity requirements for master outline', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('open plot threads from previous books');
    expect(result).toContain('series arc');
  });

  it('includes series continuity notes requirement for research notes', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('Series Continuity Notes');
  });

  it('shows book number in project brief', () => {
    const result = buildOutlinerPrompt({ ...baseParams, series: testSeriesConfig });
    expect(result).toContain('**Series**: Book 2');
  });
});

describe('buildWriterPrompt — series support', () => {
  const baseParams = {
    chapterNumber: 3,
    chapterOutline: '## Chapter 3\n\nEvents happen.',
    predecessorChapters: [1, 2],
    continuityState: baseContinuityState,
    style: testStyle,
    wordCountTarget: 4000,
  };

  it('includes series reference materials when seriesBookNumber is provided', () => {
    const result = buildWriterPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('Series Reference Materials');
    expect(result).toContain('Book 2');
  });

  it('does not include series section when seriesBookNumber is absent', () => {
    const result = buildWriterPrompt(baseParams);
    expect(result).not.toContain('Series Reference Materials');
  });

  it('references previous book character and world bibles', () => {
    const result = buildWriterPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('reference/book-N/outline/character-bible.md');
    expect(result).toContain('reference/book-N/outline/world-bible.md');
  });

  it('references previous book continuity states', () => {
    const result = buildWriterPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('reference/book-N/notes/continuity-state.json');
  });

  it('references series bible', () => {
    const result = buildWriterPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('reference/series-bible.md');
  });

  it('instructs honouring returning character voice', () => {
    const result = buildWriterPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('returning characters');
    expect(result).toContain('established voice');
  });
});

describe('buildContinuityCheckerPrompt — series support', () => {
  const baseParams = {
    chapterNumber: 1,
    existingContinuityState: baseContinuityState,
  };

  it('includes series context when seriesBookNumber is provided', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('Series Context');
    expect(result).toContain('Book 2');
  });

  it('does not include series context when seriesBookNumber is absent', () => {
    const result = buildContinuityCheckerPrompt(baseParams);
    expect(result).not.toContain('Series Context');
  });

  it('references previous book reference materials', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('reference/book-N/notes/continuity-state.json');
    expect(result).toContain('reference/book-N/outline/character-bible.md');
    expect(result).toContain('reference/book-N/outline/world-bible.md');
  });

  it('adds SERIES_CONTINUITY issue type', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('SERIES_CONTINUITY');
  });
});

describe('buildEditorPrompt — series support', () => {
  const baseParams = {
    chapterNumber: 1,
    style: testStyle,
    wordCountTarget: 4000,
    continuityState: baseContinuityState,
    prNumber: 42,
  };

  it('includes series continuity criterion when seriesBookNumber is provided', () => {
    const result = buildEditorPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('Series Continuity');
    expect(result).toContain('Book 2');
  });

  it('does not include series criterion when seriesBookNumber is absent', () => {
    const result = buildEditorPrompt(baseParams);
    expect(result).not.toContain('Series Continuity');
  });

  it('adds SERIES_CONTINUITY to category list', () => {
    const result = buildEditorPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('SERIES_CONTINUITY');
  });

  it('does not add SERIES_CONTINUITY to category list for standalone books', () => {
    const result = buildEditorPrompt(baseParams);
    expect(result).not.toContain('SERIES_CONTINUITY');
  });
});

// ---------------------------------------------------------------------------
// buildEditorPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildEditorPrompt — non-fiction gate', () => {
  const baseParams = {
    chapterNumber: 1,
    style: testStyle,
    wordCountTarget: 4000,
    continuityState: baseContinuityState,
    prNumber: 42,
  };

  it('uses fiction criteria by default (no projectType passed)', () => {
    const result = buildEditorPrompt(baseParams);
    expect(result).toContain('CHARACTER');
    expect(result).toContain('PACING');
    expect(result).toContain('Climax Execution');
    expect(result).not.toContain('Sourcing Discipline');
  });

  it('uses fiction criteria for NOVEL projectType', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NOVEL });
    expect(result).toContain('CHARACTER');
    expect(result).toContain('PACING');
    expect(result).not.toContain('Sourcing Discipline');
  });

  it('uses fiction criteria for NOVELLA projectType', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NOVELLA });
    expect(result).toContain('CHARACTER');
    expect(result).toContain('PACING');
  });

  it('uses fiction criteria for SHORT_STORY_COLLECTION projectType', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.SHORT_STORY_COLLECTION });
    expect(result).toContain('CHARACTER');
    expect(result).toContain('PACING');
  });

  it('uses non-fiction criteria for NON_FICTION projectType', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Sourcing Discipline');
    expect(result).toContain('Subject Fidelity');
    expect(result).toContain('Argument and Flow');
    expect(result).toContain('Factual Continuity');
  });

  it('non-fiction criteria omit fiction-specific categories', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    // The non-fiction category list should not include PACING or CHARACTER as standalone categories.
    // PLOT, WORD_COUNT, STYLE, PROSE, CONTINUITY remain; SOURCING/SUBJECT/ARGUMENT replace the fiction-specific ones.
    expect(result).not.toContain('Pacing and Scene Structure');
    expect(result).not.toContain('Character Voice');
    expect(result).not.toContain('Subtext and Dialogue');
    expect(result).not.toContain('Climax Execution');
  });

  it('non-fiction criteria explicitly forbid scene-grade demands', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('do NOT demand "scene-grade"');
  });

  it('non-fiction criteria call out fabrication watch with sub-classes', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('FABRICATION');
    expect(result).toContain('CITATION');
    expect(result).toContain('HEDGING');
    expect(result).toContain('UNSOURCED SPECIFIC');
  });

  it('non-fiction category list contains SOURCING and replaces fiction-only categories', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    // Find the line listing the categories (CATEGORY is one of: ...)
    expect(result).toContain('SOURCING');
    expect(result).toContain('SUBJECT');
    expect(result).toContain('ARGUMENT');
    // PLOT, WORD_COUNT, STYLE, PROSE, CONTINUITY are still part of the list
    expect(result).toContain('PLOT');
    expect(result).toContain('WORD_COUNT');
  });

  it('non-fiction prompt names the genre explicitly in the role intro', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('non-fiction');
    expect(result).toContain('public-record');
  });

  it('non-fiction Reference Materials reframes character bible and world bible for non-fiction', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('subject profiles drawn from the public record');
    expect(result).toContain('working bibliography');
  });

  it('non-fiction prompt still preserves shared scaffolding (verdict, gh pr review, guard rails)', () => {
    const result = buildEditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Guard Rails');
    expect(result).toContain('gh pr comment 42');
    expect(result).toContain('gh pr review 42 --approve');
    expect(result).toContain('gh pr review 42 --request-changes');
    expect(result).toContain('VERDICT: APPROVE');
    expect(result).toContain('VERDICT: REQUEST_CHANGES');
    expect(result).toContain('SELF-OWNED PR FALLBACK');
  });

  it('non-fiction prompt still respects style.tense, style.pov, word count', () => {
    const result = buildEditorPrompt({
      ...baseParams,
      projectType: ProjectType.NON_FICTION,
      wordCountTarget: 2916,
    });
    expect(result).toContain('literary');
    expect(result).toContain('past');
    expect(result).toContain('third-limited');
    expect(result).toContain('2,916');
  });

  it('non-fiction prompt supports series mode (adds Series Continuity)', () => {
    const result = buildEditorPrompt({
      ...baseParams,
      projectType: ProjectType.NON_FICTION,
      seriesBookNumber: 2,
    });
    expect(result).toContain('Series Continuity');
    expect(result).toContain('Book 2');
    expect(result).toContain('SERIES_CONTINUITY');
  });
});

describe('buildAuditorPrompt — series support', () => {
  const baseParams = {
    chapterCount: 22,
    repoName: 'the-house-remembers',
  };

  it('includes series context when seriesBookNumber is provided', () => {
    const result = buildAuditorPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('Series Context');
    expect(result).toContain('Book 2');
  });

  it('does not include series context when seriesBookNumber is absent', () => {
    const result = buildAuditorPrompt(baseParams);
    expect(result).not.toContain('Series Context');
  });

  it('references previous book reference materials', () => {
    const result = buildAuditorPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('reference/series-bible.md');
    expect(result).toContain('reference/book-N/outline/character-bible.md');
    expect(result).toContain('reference/book-N/outline/world-bible.md');
    expect(result).toContain('reference/book-N/notes/continuity-state.json');
  });

  it('adds SERIES_INCONSISTENCY issue category', () => {
    const result = buildAuditorPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('SERIES_INCONSISTENCY');
  });
});

// ---------------------------------------------------------------------------
// buildContinuityFixerPrompt
// ---------------------------------------------------------------------------

describe('buildContinuityFixerPrompt', () => {
  const params: Parameters<typeof buildContinuityFixerPrompt>[0] = {
    chapterCount: 24,
    repoName: 'the-dark-tower',
  };

  it('returns a non-empty string', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes the chapter count', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('24');
  });

  it('includes the repo name', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('the-dark-tower');
  });

  it('references the audit report and issues file as inputs', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('notes/continuity-audit-report.md');
    expect(result).toContain('notes/audit-workspace/issues.json');
  });

  it('references the world-state file as a reconciliation input', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('notes/audit-workspace/world-state.json');
  });

  it('classifies issues into MINIMAL_EDIT, MULTI_EDIT, and UNFIXABLE', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('MINIMAL_EDIT');
    expect(result).toContain('MULTI_EDIT');
    expect(result).toContain('UNFIXABLE');
  });

  it('lists per-category guidance for every audit issue category', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('CONTRADICTION');
    expect(result).toContain('CHARACTER_INCONSISTENCY');
    expect(result).toContain('TIMELINE_ERROR');
    expect(result).toContain('LOCATION_ERROR');
    expect(result).toContain('UNRESOLVED_THREAD');
  });

  it('instructs unfixable issues to be documented in unfixable-issues.md', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('notes/audit-workspace/unfixable-issues.md');
  });

  it('instructs the no-op exit when the audit found zero issues', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('No-op Completion');
    expect(result).toContain('empty array');
  });

  it('instructs commit-and-push using git', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('git add');
    expect(result).toContain('git commit');
    expect(result).toContain('git push');
  });

  it('instructs gh issue creation when there are unfixable findings', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('gh issue create');
    expect(result).toContain('continuity-fix');
  });

  it('includes shared guard rails', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('Guard Rails');
  });

  it('includes shared CLI instructions', () => {
    const result = buildContinuityFixerPrompt(params);
    expect(result).toContain('Claude Code CLI');
  });
});

describe('buildContinuityFixerPrompt — series support', () => {
  const baseParams = {
    chapterCount: 22,
    repoName: 'the-house-remembers',
  };

  it('includes series context when seriesBookNumber is provided', () => {
    const result = buildContinuityFixerPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('Series Context');
    expect(result).toContain('Book 2');
  });

  it('does not include series context when seriesBookNumber is absent', () => {
    const result = buildContinuityFixerPrompt(baseParams);
    expect(result).not.toContain('Series Context');
  });

  it('references previous book reference materials when in a series', () => {
    const result = buildContinuityFixerPrompt({ ...baseParams, seriesBookNumber: 2 });
    expect(result).toContain('reference/series-bible.md');
    expect(result).toContain('reference/book-N/outline/character-bible.md');
    expect(result).toContain('reference/book-N/outline/world-bible.md');
    expect(result).toContain('reference/book-N/notes/continuity-state.json');
  });
});

// ===========================================================================
// Non-fiction gates (fiction → non-fiction prompt-content swap)
// ===========================================================================

// ---------------------------------------------------------------------------
// buildOutlinerPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildOutlinerPrompt — non-fiction gate', () => {
  const baseParams = {
    title: 'The Meridian Three',
    premise: 'A reported business biography of three founders.',
    genre: 'Business biography',
    targetWordCount: 35000,
    chapterCount: 12,
    style: testStyle,
  };

  it('uses fiction architecture for NOVEL', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NOVEL });
    expect(result).toContain('Story Architecture');
    expect(result).toContain('Climax — the chapter that justifies every chapter before it');
    expect(result).toContain('Want / Need / Flaw / Lie they believe / Ghost');
    expect(result).not.toContain('Reporting Architecture');
  });

  it('uses non-fiction reporting architecture for NON_FICTION', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Reporting Architecture');
    expect(result).toContain('Subject portraits');
    expect(result).toContain('public record');
    expect(result).toContain('structural anchors');
    expect(result).not.toContain('Story Architecture');
  });

  it('non-fiction outliner forbids invented arcs on real subjects', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('do **not** design a fictional arc');
    expect(result).toContain('Real people do not have lies-they-believe or ghosts');
    expect(result).toContain('Explicitly NOT included');
  });

  it('non-fiction outliner replaces Climax with structural-anchor chapter concept', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('structural-anchor chapter');
    expect(result).toContain('founding decision');
    expect(result).toContain('recognition payoff');
    expect(result).toContain('pivot');
    expect(result).not.toContain('Climax — the chapter that justifies every chapter before it');
  });

  it('non-fiction outliner names fabrication failure modes', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Fabricated dramatization');
    expect(result).toContain('Hagiography');
    expect(result).toContain('Tell-all');
    expect(result).toContain('Imagined interior on real people');
  });

  it('non-fiction outliner mandates web research', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('WebSearch and WebFetch');
    expect(result).toContain('working bibliography');
  });

  it('non-fiction outliner replaces character bible spec with subject bible (no want/need/flaw)', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('subject bible');
    expect(result).toContain('Public-record biographical facts');
    expect(result).toContain('Notable verbatim quotes');
  });

  it('non-fiction outliner replaces world bible with institutional landscape', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('institutional landscape');
    expect(result).toContain('Named organizations, programs, products, regulations');
  });

  it('non-fiction outliner research-notes spec demands working bibliography and on-sourcing front matter', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Working bibliography');
    expect(result).toContain('On Sourcing');
  });

  it('non-fiction outliner preserves shared scaffolding (project brief, completion, file paths)', () => {
    const result = buildOutlinerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('The Meridian Three');
    expect(result).toContain('Business biography');
    expect(result).toContain('35,000');
    expect(result).toContain('outline/master-outline.md');
    expect(result).toContain('outline/character-bible.md');
    expect(result).toContain('outline/world-bible.md');
    expect(result).toContain('notes/research-notes.md');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildPlannerPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildPlannerPrompt — non-fiction gate', () => {
  it('uses fiction climax-convergence rule by default', () => {
    const result = buildPlannerPrompt({ chapterCount: 10 });
    expect(result).toContain('Climax convergence');
    expect(result).not.toContain('Structural-anchor convergence');
  });

  it('uses non-fiction structural-anchor convergence rule for NON_FICTION', () => {
    const result = buildPlannerPrompt({ chapterCount: 10, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Structural-anchor convergence');
    expect(result).toContain('founding decision');
    expect(result).not.toContain('Climax convergence');
  });

  it('non-fiction planner reframes reference-materials guidance', () => {
    const result = buildPlannerPrompt({ chapterCount: 10, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('subject bible');
    expect(result).toContain('institutional landscape');
    expect(result).toContain('structural-function labels');
  });

  it('non-fiction planner preserves task-graph schema and shared scaffolding', () => {
    const result = buildPlannerPrompt({ chapterCount: 10, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('task-graph.json');
    expect(result).toContain('"nodes"');
    expect(result).toContain('"batches"');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildWriterPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildWriterPrompt — non-fiction gate', () => {
  const baseParams = {
    chapterNumber: 5,
    chapterOutline: '## Chapter 5: The Decision\n\nThe founding decision in 2014.',
    predecessorChapters: [3, 4],
    continuityState: baseContinuityState,
    style: testStyle,
    wordCountTarget: 4000,
  };

  it('uses fiction craft (scene structure, show/tell) by default', () => {
    const result = buildWriterPrompt(baseParams);
    expect(result).toContain('Scene structure');
    expect(result).toContain('Objective');
    expect(result).toContain('Obstacle');
    expect(result).toContain('Show pivotal moments; tell connective tissue');
    expect(result).not.toContain('Paragraph-grade analytical structure');
  });

  it('uses non-fiction craft for NON_FICTION', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Paragraph-grade analytical structure');
    expect(result).toContain('Sourcing discipline');
    expect(result).toContain('Where scene-grade rendering IS allowed');
    expect(result).not.toContain('Scene structure\n\nBuild each scene');
  });

  it('non-fiction writer explicitly forbids fabrication classes', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Imagined interior is never allowed');
    expect(result).toContain('Imagined named participants are never allowed');
    expect(result).toContain('Imagined sensory texture is never allowed');
    expect(result).toContain('You cannot fabricate');
  });

  it('non-fiction writer swaps the AI-cliche watchlist for non-fiction tics observed in editor reviews', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('"the kind of X"');
    expect(result).toContain('"What X taught / bought / added"');
    expect(result).toContain('Inversion-aphorism patterns');
    expect(result).toContain('Hyphen-stack noun phrases');
    expect(result).toContain('Sourcing meta-commentary inside the prose');
  });

  it('non-fiction writer mandates WebSearch / WebFetch in writing instructions', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('WebSearch');
    expect(result).toContain('WebFetch');
  });

  it('non-fiction writer replaces climax handling with structural-anchor handling', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('When this chapter is the structural anchor');
    expect(result).not.toContain('When this chapter is the climax');
  });

  it('non-fiction writer reference-materials reframes bibles and includes working bibliography', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Subject bible');
    expect(result).toContain('Institutional landscape');
    expect(result).toContain('Working bibliography');
  });

  it('non-fiction writer preserves shared scaffolding (chapter file path, word count, completion, gh pr create)', () => {
    const result = buildWriterPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('manuscript/chapter-05.md');
    expect(result).toContain('4,000');
    expect(result).toContain('gh pr create');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildReviserPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildReviserPrompt — non-fiction gate', () => {
  const baseParams = {
    reviewComments: '**[SOURCING / CITATION]** quote needs publication.',
    style: testStyle,
    wordCountTarget: 4000,
    revisionRound: 1,
    chapterNumber: 5,
  };

  it('uses fiction reference-materials and instructions by default', () => {
    const result = buildReviserPrompt(baseParams);
    expect(result).toContain('character profiles, voice signatures, want/need/flaw');
    expect(result).not.toContain('Subject bible');
  });

  it('uses non-fiction reference-materials and SOURCING-aware instructions for NON_FICTION', () => {
    const result = buildReviserPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Subject bible');
    expect(result).toContain('Working bibliography');
    expect(result).toContain('SOURCING / FABRICATION');
    expect(result).toContain('SOURCING / CITATION');
    expect(result).toContain('SOURCING / HEDGING');
    expect(result).toContain('verify before editing');
  });

  it('non-fiction reviser self-check requires citation and hedging, forbids new fabrication', () => {
    const result = buildReviserPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Every direct quote in the revised passages still names its publication source');
    expect(result).toContain('Every analytical inference in the revised passages is explicitly hedged');
    expect(result).toContain('No new invented texture');
  });

  it('non-fiction reviser preserves shared scaffolding', () => {
    const result = buildReviserPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('manuscript/chapter-05.md');
    expect(result).toContain('round 1');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildContinuityCheckerPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildContinuityCheckerPrompt — non-fiction gate', () => {
  const baseParams = {
    chapterNumber: 5,
    existingContinuityState: baseContinuityState,
  };

  it('uses fiction issue types by default', () => {
    const result = buildContinuityCheckerPrompt(baseParams);
    expect(result).toContain('CHARACTER consistency');
    expect(result).toContain('PLOT_THREAD consistency');
    expect(result).toContain('WORLD_STATE consistency');
    expect(result).toContain('narrative summary');
  });

  it('uses non-fiction factual-consistency types for NON_FICTION', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('SUBJECT consistency');
    expect(result).toContain('ENTITY consistency');
    expect(result).toContain('CITATION consistency');
    expect(result).toContain('SOURCING completeness');
    expect(result).toContain('Factual Continuity Audit');
  });

  it('non-fiction continuity-checker reframes the JSON schema with non-fiction semantics in comments', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('Subjects (real people)');
    expect(result).toContain('public-record');
    expect(result).toContain('Analytical threads');
    expect(result).toContain('Cited factual claims');
  });

  it('non-fiction continuity-checker chapter summary is a factual summary keyed to claims, not narrative', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('factual summary');
    expect(result).toContain('central analytical claim');
    expect(result).toContain('factual checkpoint');
  });

  it('non-fiction continuity-checker preserves shared scaffolding and file paths', () => {
    const result = buildContinuityCheckerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('continuity-delta.json');
    expect(result).toContain('continuity-report-chapter-05.md');
    expect(result).toContain('notes/chapter-05-summary.md');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildAuditorPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildAuditorPrompt — non-fiction gate', () => {
  const baseParams = {
    chapterCount: 12,
    repoName: 'the-meridian-three',
  };

  it('uses fiction issue categories by default', () => {
    const result = buildAuditorPrompt(baseParams);
    expect(result).toContain('UNRESOLVED_THREAD');
    expect(result).toContain('CHARACTER_INCONSISTENCY');
    expect(result).toContain('LOCATION_ERROR');
    expect(result).not.toContain('SUBJECT_INCONSISTENCY');
    expect(result).not.toContain('CITATION_ERROR');
  });

  it('uses non-fiction factual issue categories for NON_FICTION', () => {
    const result = buildAuditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('UNSUPPORTED_CLAIM');
    expect(result).toContain('SUBJECT_INCONSISTENCY');
    expect(result).toContain('ENTITY_ERROR');
    expect(result).toContain('CITATION_ERROR');
    expect(result).not.toContain('UNRESOLVED_THREAD');
    expect(result).not.toContain('CHARACTER_INCONSISTENCY');
    expect(result).not.toContain('LOCATION_ERROR');
  });

  it('non-fiction auditor world-state schema illustrates non-fiction semantics', () => {
    const result = buildAuditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('publicTitle');
    expect(result).toContain('source');
    expect(result).toContain('Analytical threads');
  });

  it('non-fiction auditor focuses on factual contradictions and citation/quote correctness', () => {
    const result = buildAuditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('holistic factual audit');
    expect(result).toContain('cumulative factual state');
    expect(result).toContain('factual contradictions and sourcing/citation issues');
  });

  it('non-fiction auditor preserves shared scaffolding (mkdir audit-workspace, gh issue create, sequential)', () => {
    const result = buildAuditorPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('mkdir -p notes/audit-workspace');
    expect(result).toContain('gh issue create');
    expect(result).toContain('continuity-audit-report.md');
    expect(result).toContain('sequentially');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildContinuityFixerPrompt — non-fiction gate
// ---------------------------------------------------------------------------

describe('buildContinuityFixerPrompt — non-fiction gate', () => {
  const baseParams = {
    chapterCount: 12,
    repoName: 'the-meridian-three',
  };

  it('uses fiction reconciliation principles and categories by default', () => {
    const result = buildContinuityFixerPrompt(baseParams);
    expect(result).toContain('The bibles win');
    expect(result).toContain('Never edit the climax or denouement');
    expect(result).toContain('UNRESOLVED_THREAD');
    expect(result).not.toContain('The public record wins');
  });

  it('uses non-fiction reconciliation principles for NON_FICTION', () => {
    const result = buildContinuityFixerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('The public record wins');
    expect(result).toContain('Never edit the structural-anchor chapter');
    expect(result).toContain('use WebFetch on the cited source to verify');
  });

  it('non-fiction fixer per-category guidance covers SOURCING / CITATION / SUBJECT / ENTITY / UNSUPPORTED_CLAIM', () => {
    const result = buildContinuityFixerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('SUBJECT_INCONSISTENCY');
    expect(result).toContain('ENTITY_ERROR');
    expect(result).toContain('CITATION_ERROR');
    expect(result).toContain('UNSUPPORTED_CLAIM');
  });

  it('non-fiction fixer self-check verifies sourcing-grounded edits and CITATION_ERROR correctness', () => {
    const result = buildContinuityFixerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('grounded in the public record');
    expect(result).toContain('For CITATION_ERROR fixes');
  });

  it('non-fiction fixer preserves shared scaffolding (no-op completion, commit-per-chapter, gh issue create)', () => {
    const result = buildContinuityFixerPrompt({ ...baseParams, projectType: ProjectType.NON_FICTION });
    expect(result).toContain('No-op Completion');
    expect(result).toContain('git add manuscript/chapter-NN.md');
    expect(result).toContain('gh issue create');
    expect(result).toContain('continuity-fix');
    expect(result).toContain('Guard Rails');
  });
});

// ---------------------------------------------------------------------------
// buildEditorPrompt — round-aware severity threshold
// ---------------------------------------------------------------------------

describe('buildEditorPrompt — round-aware severity threshold', () => {
  const baseParams = {
    chapterNumber: 1,
    style: testStyle,
    wordCountTarget: 4000,
    continuityState: baseContinuityState,
    prNumber: 42,
  };

  it('defaults to round 0 (full coverage) when revisionRound omitted', () => {
    const result = buildEditorPrompt(baseParams);
    expect(result).toContain('Your job at this stage is **coverage**');
    expect(result).toContain('Report every real issue you find');
    expect(result).toContain('REQUEST_CHANGES if any CRITICAL or MAJOR finding exists');
  });

  it('round 0 = full coverage band', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 0 });
    expect(result).toContain('Your job at this stage is **coverage**');
    expect(result).toContain('Verdict threshold for this round.');
  });

  it('round 2 still in full coverage band', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 2 });
    expect(result).toContain('Your job at this stage is **coverage**');
    expect(result).not.toContain('convergence pressure');
    expect(result).not.toContain('Drop MINOR findings entirely');
    expect(result).not.toContain('Report only CRITICAL findings');
  });

  it('round 3 enters major-only band', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 3 });
    expect(result).toContain('revision round 3');
    expect(result).toContain('convergence pressure');
    expect(result).toContain('Drop MINOR findings entirely');
    expect(result).toContain('Report only **CRITICAL** and **MAJOR** findings');
    expect(result).not.toContain('Your job at this stage is **coverage**');
    expect(result).not.toContain('Report only CRITICAL findings');
    expect(result).toContain('Verdict threshold for this round (round 3-4)');
  });

  it('round 4 still in major-only band', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 4 });
    expect(result).toContain('revision round 4');
    expect(result).toContain('Drop MINOR findings entirely');
    expect(result).not.toContain('Report only CRITICAL findings');
  });

  it('round 5 enters critical-only band', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 5 });
    expect(result).toContain('revision round 5');
    expect(result).toContain('the editorial bar to keep iterating must be high');
    expect(result).toContain('**Report only CRITICAL findings**');
    expect(result).toContain('Do not report MAJOR or MINOR findings at this round');
    expect(result).toContain('Verdict threshold for this round (round 5+)');
    expect(result).toContain('REQUEST_CHANGES only if at least one CRITICAL finding remains');
  });

  it('round 7 still in critical-only band', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 7 });
    expect(result).toContain('revision round 7');
    expect(result).toContain('**Report only CRITICAL findings**');
    expect(result).not.toContain('Drop MINOR findings entirely');
  });

  it('round number is shown in the PR comment template heading', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 4 });
    expect(result).toContain('## Editorial Review — Round 4');
  });

  it('round 0 PR comment template omits the round suffix', () => {
    const result = buildEditorPrompt({ ...baseParams, revisionRound: 0 });
    expect(result).toContain('## Editorial Review');
    expect(result).not.toContain('## Editorial Review — Round');
  });

  it('round-aware severity threshold appears in the criteria-collection instructions', () => {
    const r2 = buildEditorPrompt({ ...baseParams, revisionRound: 2 });
    expect(r2).toContain('Do not filter at this stage — surface everything.');

    const r3 = buildEditorPrompt({ ...baseParams, revisionRound: 3 });
    expect(r3).toContain('Skip MINOR findings entirely');

    const r5 = buildEditorPrompt({ ...baseParams, revisionRound: 5 });
    expect(r5).toContain('Skip MAJOR and MINOR findings entirely; record only CRITICAL.');
  });

  it('round-aware behavior applies in non-fiction mode too', () => {
    const r5 = buildEditorPrompt({ ...baseParams, revisionRound: 5, projectType: ProjectType.NON_FICTION });
    expect(r5).toContain('**Report only CRITICAL findings**');
    expect(r5).toContain('Sourcing Discipline');
    expect(r5).toContain('REQUEST_CHANGES only if at least one CRITICAL finding remains');
  });

  it('round-aware behavior applies in fiction mode too', () => {
    const r4 = buildEditorPrompt({ ...baseParams, revisionRound: 4, projectType: ProjectType.NOVEL });
    expect(r4).toContain('Drop MINOR findings entirely');
    expect(r4).toContain('Character Voice');
  });

  it('preserves shared scaffolding across all rounds', () => {
    for (const round of [0, 2, 3, 4, 5, 8]) {
      const result = buildEditorPrompt({ ...baseParams, revisionRound: round });
      expect(result).toContain('Guard Rails');
      expect(result).toContain('manuscript/chapter-01.md');
      expect(result).toContain('gh pr review 42');
      expect(result).toContain('VERDICT: APPROVE');
      expect(result).toContain('VERDICT: REQUEST_CHANGES');
      expect(result).toContain('SELF-OWNED PR FALLBACK');
    }
  });
});
