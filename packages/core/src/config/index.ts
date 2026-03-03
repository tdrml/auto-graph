export { ProjectType, ProjectConfigSchema, EnvironmentConfigSchema, StyleSchema } from './schemas.js';
export type { ProjectConfig, EnvironmentConfig, Style } from './types.js';
export { loadEnvironmentConfig, validateProjectConfig } from './loader.js';
export {
  WORD_COUNT_DEFAULTS,
  CHAPTER_COUNT_DEFAULTS,
} from './defaults.js';
export type { WordCountRange, ChapterCountRange } from './defaults.js';
