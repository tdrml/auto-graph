import { ZodError } from 'zod';
import { EnvironmentConfigSchema, ProjectConfigSchema } from './schemas.js';
import type { EnvironmentConfig, ProjectConfig } from './types.js';

export function loadEnvironmentConfig(): EnvironmentConfig {
  try {
    return EnvironmentConfigSchema.parse(process.env);
  } catch (err) {
    if (err instanceof ZodError) {
      const missing = err.issues.map((i) => i.path.join('.')).join(', ');
      throw new Error(
        `Environment configuration is invalid. Missing or invalid variables: ${missing}\n${err.message}`,
      );
    }
    throw err;
  }
}

export function validateProjectConfig(input: unknown): ProjectConfig {
  return ProjectConfigSchema.parse(input);
}
