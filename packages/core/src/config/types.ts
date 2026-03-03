import { z } from 'zod';
import {
  EnvironmentConfigSchema,
  ProjectConfigSchema,
  StyleSchema,
} from './schemas.js';

export type Style = z.infer<typeof StyleSchema>;
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
export type EnvironmentConfig = z.infer<typeof EnvironmentConfigSchema>;
