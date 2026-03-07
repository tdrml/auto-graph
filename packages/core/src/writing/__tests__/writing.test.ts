import { describe, it, expect } from 'vitest';
import {
  mergeContinuityState,
  pruneContinuityState,
  validateWordCount,
  parseChapterMarkdown,
  assembleManuscript,
  checkStyleConsistency,
  getChapterFilePath,
} from '../index.js';
import type { ContinuityState } from '../index.js';

// ---------------------------------------------------------------------------
// ContinuityState / mergeContinuityState
// ---------------------------------------------------------------------------

const baseContinuity: ContinuityState = {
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
  timeline: [
    {
      chapterNumber: 1,
      events: ['Alice enters forest'],
      timeOfDay: 'morning',
    },
  ],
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
  worldState: { weather: 'sunny' },
};

describe('mergeContinuityState', () => {
  it('merges new characters', () => {
    const update: Partial<ContinuityState> = {
      characters: [
        {
          name: 'Bob',
          aliases: [],
          currentLocation: 'Village',
          status: 'alive',
          lastAppearanceChapter: 2,
          relationships: ['Alice'],
        },
      ],
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.characters).toHaveLength(2);
    expect(result.characters[1]!.name).toBe('Bob');
  });

  it('updates existing character by name', () => {
    const update: Partial<ContinuityState> = {
      characters: [
        {
          name: 'Alice',
          aliases: ['Al'],
          currentLocation: 'Mountain',
          status: 'alive',
          lastAppearanceChapter: 3,
          relationships: ['Bob'],
        },
      ],
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.characters).toHaveLength(1);
    expect(result.characters[0]!.currentLocation).toBe('Mountain');
    expect(result.characters[0]!.lastAppearanceChapter).toBe(3);
  });

  it('merges new timeline entries and sorts by chapter', () => {
    const update: Partial<ContinuityState> = {
      timeline: [{ chapterNumber: 3, events: ['Dragon defeated'] }],
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.timeline).toHaveLength(2);
    expect(result.timeline[0]!.chapterNumber).toBe(1);
    expect(result.timeline[1]!.chapterNumber).toBe(3);
  });

  it('appends events to existing timeline entry', () => {
    const update: Partial<ContinuityState> = {
      timeline: [{ chapterNumber: 1, events: ['Alice finds map'] }],
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.timeline[0]!.events).toHaveLength(2);
    expect(result.timeline[0]!.events).toContain('Alice finds map');
  });

  it('merges new plot threads', () => {
    const update: Partial<ContinuityState> = {
      plotThreads: [
        {
          threadId: 'thread-2',
          title: 'Romance',
          status: 'open',
          introducedChapter: 2,
          lastMentionedChapter: 2,
          keyEvents: ['First meeting'],
        },
      ],
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.plotThreads).toHaveLength(2);
  });

  it('updates existing plot thread status and appends keyEvents', () => {
    const update: Partial<ContinuityState> = {
      plotThreads: [
        {
          threadId: 'thread-1',
          title: 'The Quest',
          status: 'resolved',
          introducedChapter: 1,
          lastMentionedChapter: 5,
          keyEvents: ['Quest completed'],
        },
      ],
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.plotThreads).toHaveLength(1);
    expect(result.plotThreads[0]!.status).toBe('resolved');
    expect(result.plotThreads[0]!.keyEvents).toContain('Quest completed');
    expect(result.plotThreads[0]!.keyEvents).toContain('Quest begins');
  });

  it('merges worldState entries', () => {
    const update: Partial<ContinuityState> = {
      worldState: { season: 'winter', weather: 'snowy' },
    };
    const result = mergeContinuityState(baseContinuity, update);
    expect(result.worldState['season']).toBe('winter');
    expect(result.worldState['weather']).toBe('snowy');
  });

  it('preserves fields not included in update', () => {
    const result = mergeContinuityState(baseContinuity, {});
    expect(result.characters).toHaveLength(1);
    expect(result.timeline).toHaveLength(1);
    expect(result.plotThreads).toHaveLength(1);
    expect(result.worldState).toEqual({ weather: 'sunny' });
  });
});

// ---------------------------------------------------------------------------
// pruneContinuityState
// ---------------------------------------------------------------------------

describe('pruneContinuityState', () => {
  const largeContinuity: ContinuityState = {
    characters: baseContinuity.characters,
    timeline: Array.from({ length: 20 }, (_, i) => ({
      chapterNumber: i + 1,
      events: [`Event A in ch${i + 1}`, `Event B in ch${i + 1}`],
    })),
    plotThreads: [
      {
        threadId: 'thread-1',
        title: 'The Quest',
        status: 'open',
        introducedChapter: 1,
        lastMentionedChapter: 20,
        keyEvents: Array.from({ length: 20 }, (_, i) => `Key event ch${i + 1}`),
      },
    ],
    worldState: { weather: 'stormy', season: 'winter' },
  };

  it('keeps only last N timeline entries', () => {
    const pruned = pruneContinuityState(largeContinuity, 5);
    expect(pruned.timeline).toHaveLength(5);
    expect(pruned.timeline[0]!.chapterNumber).toBe(16);
    expect(pruned.timeline[4]!.chapterNumber).toBe(20);
  });

  it('truncates keyEvents per plot thread to last N', () => {
    const pruned = pruneContinuityState(largeContinuity, 5);
    expect(pruned.plotThreads[0]!.keyEvents).toHaveLength(5);
    expect(pruned.plotThreads[0]!.keyEvents[0]).toBe('Key event ch16');
  });

  it('preserves all characters', () => {
    const pruned = pruneContinuityState(largeContinuity, 5);
    expect(pruned.characters).toEqual(largeContinuity.characters);
  });

  it('preserves all worldState', () => {
    const pruned = pruneContinuityState(largeContinuity, 5);
    expect(pruned.worldState).toEqual(largeContinuity.worldState);
  });

  it('preserves plot thread metadata (status, title, etc.)', () => {
    const pruned = pruneContinuityState(largeContinuity, 5);
    expect(pruned.plotThreads[0]!.threadId).toBe('thread-1');
    expect(pruned.plotThreads[0]!.status).toBe('open');
    expect(pruned.plotThreads[0]!.lastMentionedChapter).toBe(20);
  });

  it('does not mutate the original state', () => {
    const original = JSON.parse(JSON.stringify(largeContinuity));
    pruneContinuityState(largeContinuity, 3);
    expect(largeContinuity).toEqual(original);
  });

  it('handles state smaller than window size', () => {
    const pruned = pruneContinuityState(baseContinuity, 10);
    expect(pruned.timeline).toHaveLength(1);
    expect(pruned.plotThreads[0]!.keyEvents).toHaveLength(1);
  });

  it('defaults to window size 5', () => {
    const pruned = pruneContinuityState(largeContinuity);
    expect(pruned.timeline).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// validateWordCount
// ---------------------------------------------------------------------------

describe('validateWordCount', () => {
  it('returns valid when word count is within range', () => {
    const text = 'The quick brown fox jumps over the lazy dog';
    const result = validateWordCount(text, { min: 5, max: 15 });
    expect(result.valid).toBe(true);
    expect(result.wordCount).toBe(9);
    expect(result.deviation).toBe(0);
  });

  it('returns invalid with negative deviation when below minimum', () => {
    const result = validateWordCount('hello world', { min: 10, max: 20 });
    expect(result.valid).toBe(false);
    expect(result.wordCount).toBe(2);
    expect(result.deviation).toBe(-8);
  });

  it('returns invalid with positive deviation when above maximum', () => {
    const text = 'one two three four five six seven eight nine ten eleven';
    const result = validateWordCount(text, { min: 1, max: 5 });
    expect(result.valid).toBe(false);
    expect(result.deviation).toBeGreaterThan(0);
  });

  it('strips markdown headings before counting', () => {
    const text = '# Chapter 1: Title\n\nSome prose here.';
    const result = validateWordCount(text, { min: 1, max: 100 });
    // "Chapter 1 Title" stripped by heading removal, "Some prose here" remains
    expect(result.wordCount).toBeLessThan(10);
  });

  it('strips bold and italic markers', () => {
    const text = '**bold text** and *italic text*';
    const result = validateWordCount(text, { min: 1, max: 10 });
    // "bold text and italic text" = 5 words after marker removal
    expect(result.wordCount).toBe(5);
  });

  it('handles empty string', () => {
    const result = validateWordCount('', { min: 0, max: 10 });
    expect(result.wordCount).toBe(0);
    expect(result.valid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// parseChapterMarkdown
// ---------------------------------------------------------------------------

const sampleChapter = `# Chapter 1: The Beginning

This is the first paragraph of the chapter.

## Scene 1

Alice walked into the forest. The trees were tall and ancient.

## Scene 2

She found a small cottage near the stream.
`;

describe('parseChapterMarkdown', () => {
  it('extracts chapter number and title', () => {
    const result = parseChapterMarkdown(sampleChapter);
    expect(result.chapterNumber).toBe(1);
    expect(result.title).toBe('The Beginning');
  });

  it('extracts sections from h2 headings', () => {
    const result = parseChapterMarkdown(sampleChapter);
    expect(result.sections.length).toBeGreaterThanOrEqual(2);
    expect(result.sections.some((s) => s.includes('## Scene 1'))).toBe(true);
    expect(result.sections.some((s) => s.includes('## Scene 2'))).toBe(true);
  });

  it('preserves rawContent', () => {
    const result = parseChapterMarkdown(sampleChapter);
    expect(result.rawContent).toBe(sampleChapter);
  });

  it('returns a wordCount', () => {
    const result = parseChapterMarkdown(sampleChapter);
    expect(result.wordCount).toBeGreaterThan(0);
  });

  it('handles chapter with double-digit number', () => {
    const content = '# Chapter 12: Midpoint\n\nBody text here.';
    const result = parseChapterMarkdown(content);
    expect(result.chapterNumber).toBe(12);
    expect(result.title).toBe('Midpoint');
  });
});

// ---------------------------------------------------------------------------
// getChapterFilePath
// ---------------------------------------------------------------------------

describe('getChapterFilePath', () => {
  it('zero-pads single-digit chapters', () => {
    expect(getChapterFilePath(3)).toBe('manuscript/chapter-03.md');
  });

  it('does not pad two-digit chapters', () => {
    expect(getChapterFilePath(12)).toBe('manuscript/chapter-12.md');
  });

  it('returns correct path for chapter 1', () => {
    expect(getChapterFilePath(1)).toBe('manuscript/chapter-01.md');
  });
});

// ---------------------------------------------------------------------------
// checkStyleConsistency
// ---------------------------------------------------------------------------

describe('checkStyleConsistency', () => {
  it('detects present-tense sentence in a past-tense narrative', () => {
    const text = 'She walked down the street. He is running fast.';
    const result = checkStyleConsistency(text, { tense: 'past', pov: 'third-person' });
    const tenseIssues = result.issues.filter((i) => i.type === 'tense-shift');
    expect(tenseIssues.length).toBeGreaterThan(0);
  });

  it('detects first-person pronoun in a third-person narrative', () => {
    const text = 'She walked into the room. I felt nervous about the meeting.';
    const result = checkStyleConsistency(text, { tense: 'past', pov: 'third-person' });
    const povIssues = result.issues.filter((i) => i.type === 'pov-shift');
    expect(povIssues.length).toBeGreaterThan(0);
  });

  it('returns no issues for consistent text', () => {
    const text = 'She walked into the room. He smiled at her. They talked quietly.';
    const result = checkStyleConsistency(text, { tense: 'past', pov: 'third-person' });
    const shiftIssues = result.issues.filter(
      (i) => i.type === 'tense-shift' || i.type === 'pov-shift',
    );
    expect(shiftIssues).toHaveLength(0);
  });

  it('flags excessive passive voice', () => {
    // Use regular -ed past participles so the heuristic regex matches
    const text =
      'The door was opened. The letter was mailed. The cake was baked. The book was borrowed.';
    const result = checkStyleConsistency(text, { tense: 'past', pov: 'third-person' });
    const passiveIssues = result.issues.filter((i) => i.type === 'passive-voice-excess');
    expect(passiveIssues.length).toBeGreaterThan(0);
  });

  it('returns StyleIssue objects with type, description, and excerpt', () => {
    const text = 'She walked in. I saw her first.';
    const result = checkStyleConsistency(text, { tense: 'past', pov: 'third-person' });
    for (const issue of result.issues) {
      expect(issue).toHaveProperty('type');
      expect(issue).toHaveProperty('description');
      expect(issue).toHaveProperty('excerpt');
    }
  });
});

// ---------------------------------------------------------------------------
// assembleManuscript
// ---------------------------------------------------------------------------

describe('assembleManuscript', () => {
  it('concatenates chapters in order with page breaks', () => {
    const chapters = [
      { chapterNumber: 2, content: '# Chapter 2: Middle\n\nMid content.' },
      { chapterNumber: 1, content: '# Chapter 1: Start\n\nStart content.' },
    ];
    const result = assembleManuscript(chapters);
    expect(result.indexOf('Chapter 1')).toBeLessThan(result.indexOf('Chapter 2'));
    expect(result).toContain('\n\n---\n\n');
  });

  it('handles a single chapter without page breaks', () => {
    const chapters = [{ chapterNumber: 1, content: '# Chapter 1: Only\n\nOnly content.' }];
    const result = assembleManuscript(chapters);
    expect(result).not.toContain('---');
    expect(result).toContain('Only content.');
  });

  it('handles three chapters in correct order', () => {
    const chapters = [
      { chapterNumber: 3, content: 'Chapter three.' },
      { chapterNumber: 1, content: 'Chapter one.' },
      { chapterNumber: 2, content: 'Chapter two.' },
    ];
    const result = assembleManuscript(chapters);
    const parts = result.split('\n\n---\n\n');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe('Chapter one.');
    expect(parts[1]).toBe('Chapter two.');
    expect(parts[2]).toBe('Chapter three.');
  });
});
