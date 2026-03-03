import { ProjectType } from './schemas.js';

export interface WordCountRange {
  min: number;
  max: number;
  chapterMin: number;
  chapterMax: number;
}

export interface ChapterCountRange {
  min: number;
  max: number;
}

export const WORD_COUNT_DEFAULTS: Record<ProjectType, WordCountRange> = {
  [ProjectType.NOVEL]: {
    min: 80_000,
    max: 150_000,
    chapterMin: 3_000,
    chapterMax: 5_000,
  },
  [ProjectType.NOVELLA]: {
    min: 20_000,
    max: 50_000,
    chapterMin: 2_500,
    chapterMax: 4_000,
  },
  [ProjectType.SHORT_STORY_COLLECTION]: {
    min: 30_000,
    max: 80_000,
    chapterMin: 3_000,
    chapterMax: 8_000,
  },
  [ProjectType.NON_FICTION]: {
    min: 40_000,
    max: 120_000,
    chapterMin: 3_000,
    chapterMax: 6_000,
  },
};

export const CHAPTER_COUNT_DEFAULTS: Record<ProjectType, ChapterCountRange> = {
  [ProjectType.NOVEL]: { min: 25, max: 40 },
  [ProjectType.NOVELLA]: { min: 8, max: 15 },
  [ProjectType.SHORT_STORY_COLLECTION]: { min: 10, max: 20 },
  [ProjectType.NON_FICTION]: { min: 10, max: 30 },
};
