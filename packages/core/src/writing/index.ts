export type {
  CharacterStatus,
  Character,
  TimelineEntry,
  PlotThreadStatus,
  PlotThread,
  ContinuityState,
  StyleIssueType,
  StyleIssue,
} from './types.js';

export { mergeContinuityState, pruneContinuityState } from './continuity.js';
export { validateWordCount } from './word-count.js';
export type { ParsedChapter } from './markdown.js';
export { parseChapterMarkdown, assembleManuscript } from './markdown.js';
export { checkStyleConsistency } from './style.js';
export { getChapterFilePath } from './paths.js';
