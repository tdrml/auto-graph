import { z } from 'zod';
import {
  EnvironmentConfigSchema,
  PreviousBookSchema,
  ProjectConfigSchema,
  SeriesConfigSchema,
  StyleSchema,
} from './schemas.js';

export type Style = z.infer<typeof StyleSchema>;
export type PreviousBook = z.infer<typeof PreviousBookSchema>;
export type SeriesConfig = z.infer<typeof SeriesConfigSchema>;
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
export type EnvironmentConfig = z.infer<typeof EnvironmentConfigSchema>;
