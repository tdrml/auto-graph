import { ZodError } from 'zod';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ProjectType,
  ProjectConfigSchema,
  EnvironmentConfigSchema,
  SeriesConfigSchema,
  validateProjectConfig,
  loadEnvironmentConfig,
  WORD_COUNT_DEFAULTS,
  CHAPTER_COUNT_DEFAULTS,
} from '../index.js';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const validStyle = {
  voice: 'third-person limited',
  tense: 'past' as const,
  pov: 'third-limited' as const,
};

const validProjectConfig = {
  projectId: 'proj-001',
  projectType: ProjectType.NOVEL,
  title: 'The Great Work',
  premise: 'A story about perseverance and discovery.',
  genre: 'Literary Fiction',
  targetWordCount: 90_000,
  chapterCount: 30,
  style: validStyle,
};

const validEnv = {
  AWS_REGION: 'us-east-1',
  DYNAMODB_TABLE_PREFIX: 'auto-graph-',
  SQS_QUEUE_URL_PREFIX: 'https://sqs.us-east-1.amazonaws.com/123456789/auto-graph-',
  ECS_CLUSTER_ARN: 'arn:aws:ecs:us-east-1:123456789:cluster/auto-graph',
  ECS_SUBNETS: 'subnet-abc,subnet-def',
  ECS_SECURITY_GROUPS: 'sg-abc123',
  GITHUB_TOKEN: 'ghp_testtoken',
  GITHUB_ORG: 'my-org',
  ORCHESTRATION_REPO: 'orchestration',
  LOG_LEVEL: 'info' as const,
};

// ---------------------------------------------------------------------------
// ProjectType enum
// ---------------------------------------------------------------------------

describe('ProjectType enum', () => {
  it('has all four expected values', () => {
    expect(ProjectType.NOVEL).toBe('NOVEL');
    expect(ProjectType.NOVELLA).toBe('NOVELLA');
    expect(ProjectType.SHORT_STORY_COLLECTION).toBe('SHORT_STORY_COLLECTION');
    expect(ProjectType.NON_FICTION).toBe('NON_FICTION');
  });
});

// ---------------------------------------------------------------------------
// Word count and chapter count defaults
// ---------------------------------------------------------------------------

describe('WORD_COUNT_DEFAULTS', () => {
  it('NOVEL has correct ranges', () => {
    expect(WORD_COUNT_DEFAULTS[ProjectType.NOVEL]).toEqual({
      min: 80_000,
      max: 150_000,
      chapterMin: 3_000,
      chapterMax: 5_000,
    });
  });

  it('NOVELLA has correct ranges', () => {
    expect(WORD_COUNT_DEFAULTS[ProjectType.NOVELLA]).toEqual({
      min: 20_000,
      max: 50_000,
      chapterMin: 2_500,
      chapterMax: 4_000,
    });
  });

  it('SHORT_STORY_COLLECTION has correct ranges', () => {
    expect(WORD_COUNT_DEFAULTS[ProjectType.SHORT_STORY_COLLECTION]).toEqual({
      min: 30_000,
      max: 80_000,
      chapterMin: 3_000,
      chapterMax: 8_000,
    });
  });

  it('NON_FICTION has correct ranges', () => {
    expect(WORD_COUNT_DEFAULTS[ProjectType.NON_FICTION]).toEqual({
      min: 40_000,
      max: 120_000,
      chapterMin: 3_000,
      chapterMax: 6_000,
    });
  });
});

describe('CHAPTER_COUNT_DEFAULTS', () => {
  it('NOVEL: 25–40 chapters', () => {
    expect(CHAPTER_COUNT_DEFAULTS[ProjectType.NOVEL]).toEqual({ min: 25, max: 40 });
  });

  it('NOVELLA: 8–15 chapters', () => {
    expect(CHAPTER_COUNT_DEFAULTS[ProjectType.NOVELLA]).toEqual({ min: 8, max: 15 });
  });

  it('SHORT_STORY_COLLECTION: 10–20 stories', () => {
    expect(CHAPTER_COUNT_DEFAULTS[ProjectType.SHORT_STORY_COLLECTION]).toEqual({ min: 10, max: 20 });
  });

  it('NON_FICTION: 10–30 chapters', () => {
    expect(CHAPTER_COUNT_DEFAULTS[ProjectType.NON_FICTION]).toEqual({ min: 10, max: 30 });
  });
});

// ---------------------------------------------------------------------------
// validateProjectConfig — happy path
// ---------------------------------------------------------------------------

describe('validateProjectConfig', () => {
  it('accepts a valid NOVEL config and returns typed result', () => {
    const result = validateProjectConfig(validProjectConfig);
    expect(result.projectId).toBe('proj-001');
    expect(result.projectType).toBe(ProjectType.NOVEL);
    expect(result.maxRevisionRounds).toBe(5); // default applied
    expect(result.concurrencyLimit).toBe(1); // default applied
  });

  it('applies default maxRevisionRounds of 5', () => {
    const result = validateProjectConfig(validProjectConfig);
    expect(result.maxRevisionRounds).toBe(5);
  });

  it('applies default concurrencyLimit of 1', () => {
    const result = validateProjectConfig(validProjectConfig);
    expect(result.concurrencyLimit).toBe(1);
  });

  it('accepts explicit maxRevisionRounds', () => {
    const result = validateProjectConfig({ ...validProjectConfig, maxRevisionRounds: 3 });
    expect(result.maxRevisionRounds).toBe(3);
  });

  it('accepts all ProjectType values', () => {
    for (const type of Object.values(ProjectType)) {
      const result = validateProjectConfig({ ...validProjectConfig, projectType: type });
      expect(result.projectType).toBe(type);
    }
  });

  it('accepts all valid pov values', () => {
    const povs = ['first', 'third-limited', 'third-omniscient', 'multiple'] as const;
    for (const pov of povs) {
      const result = validateProjectConfig({ ...validProjectConfig, style: { ...validStyle, pov } });
      expect(result.style.pov).toBe(pov);
    }
  });

  it('accepts all valid tense values', () => {
    const tenses = ['past', 'present'] as const;
    for (const tense of tenses) {
      const result = validateProjectConfig({ ...validProjectConfig, style: { ...validStyle, tense } });
      expect(result.style.tense).toBe(tense);
    }
  });

  // -------------------------------------------------------------------------
  // Validation errors
  // -------------------------------------------------------------------------

  it('throws ZodError for missing required field', () => {
    const { projectId: _removed, ...withoutId } = validProjectConfig;
    expect(() => validateProjectConfig(withoutId)).toThrow(ZodError);
  });

  it('throws ZodError for invalid projectType', () => {
    expect(() =>
      validateProjectConfig({ ...validProjectConfig, projectType: 'SCREENPLAY' }),
    ).toThrow(ZodError);
  });

  it('throws ZodError for invalid pov', () => {
    expect(() =>
      validateProjectConfig({
        ...validProjectConfig,
        style: { ...validStyle, pov: 'second' },
      }),
    ).toThrow(ZodError);
  });

  it('throws ZodError for invalid tense', () => {
    expect(() =>
      validateProjectConfig({
        ...validProjectConfig,
        style: { ...validStyle, tense: 'future' },
      }),
    ).toThrow(ZodError);
  });

  it('throws ZodError for non-integer targetWordCount', () => {
    expect(() =>
      validateProjectConfig({ ...validProjectConfig, targetWordCount: 90_000.5 }),
    ).toThrow(ZodError);
  });

  it('throws ZodError for negative chapterCount', () => {
    expect(() =>
      validateProjectConfig({ ...validProjectConfig, chapterCount: -1 }),
    ).toThrow(ZodError);
  });

  it('throws ZodError for null input', () => {
    expect(() => validateProjectConfig(null)).toThrow(ZodError);
  });
});

// ---------------------------------------------------------------------------
// ProjectConfigSchema — direct schema tests
// ---------------------------------------------------------------------------

describe('ProjectConfigSchema', () => {
  it('safeParse returns success for valid input', () => {
    const result = ProjectConfigSchema.safeParse(validProjectConfig);
    expect(result.success).toBe(true);
  });

  it('safeParse returns failure with descriptive errors for invalid input', () => {
    const result = ProjectConfigSchema.safeParse({ projectId: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message);
      expect(messages.some((m) => m.includes('projectId'))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// EnvironmentConfigSchema — direct schema tests
// ---------------------------------------------------------------------------

describe('EnvironmentConfigSchema', () => {
  it('validates a complete valid environment object', () => {
    const result = EnvironmentConfigSchema.safeParse(validEnv);
    expect(result.success).toBe(true);
  });

  it('applies default LOG_LEVEL of info when not provided', () => {
    const { LOG_LEVEL: _removed, ...withoutLogLevel } = validEnv;
    const result = EnvironmentConfigSchema.safeParse(withoutLogLevel);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.LOG_LEVEL).toBe('info');
    }
  });

  it('fails when a required field is missing', () => {
    const { GITHUB_TOKEN: _removed, ...withoutKey } = validEnv;
    const result = EnvironmentConfigSchema.safeParse(withoutKey);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path[0]);
      expect(paths).toContain('GITHUB_TOKEN');
    }
  });

  it('rejects invalid LOG_LEVEL value', () => {
    const result = EnvironmentConfigSchema.safeParse({ ...validEnv, LOG_LEVEL: 'verbose' });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// loadEnvironmentConfig — integration with process.env
// ---------------------------------------------------------------------------

describe('loadEnvironmentConfig', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    // Restore original env
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
  });

  it('reads from process.env and returns validated config', () => {
    Object.assign(process.env, validEnv);
    const config = loadEnvironmentConfig();
    expect(config.AWS_REGION).toBe('us-east-1');
    expect(config.GITHUB_ORG).toBe('my-org');
    expect(config.LOG_LEVEL).toBe('info');
  });

  it('throws an error with a descriptive message when required vars are missing', () => {
    delete process.env['GITHUB_TOKEN'];
    // Make sure all other required vars are present
    const { GITHUB_TOKEN: _g, ...rest } = validEnv;
    Object.assign(process.env, rest);

    expect(() => loadEnvironmentConfig()).toThrowError(
      /Environment configuration is invalid/,
    );
  });

  it('includes missing variable names in the error message', () => {
    // Clear all required env vars we care about
    const required = [
      'AWS_REGION',
      'DYNAMODB_TABLE_PREFIX',
      'SQS_QUEUE_URL_PREFIX',
      'ECS_CLUSTER_ARN',
      'ECS_SUBNETS',
      'ECS_SECURITY_GROUPS',
      'GITHUB_TOKEN',
      'GITHUB_ORG',
      'ORCHESTRATION_REPO',
    ];
    for (const key of required) {
      delete process.env[key];
    }

    let caughtError: Error | undefined;
    try {
      loadEnvironmentConfig();
    } catch (e) {
      caughtError = e as Error;
    }
    expect(caughtError).toBeDefined();
    expect(caughtError?.message).toMatch(/AWS_REGION/);
  });
});

// ---------------------------------------------------------------------------
// SeriesConfigSchema
// ---------------------------------------------------------------------------

describe('SeriesConfigSchema', () => {
  const validSeriesConfig = {
    bookNumber: 2,
    previousBooks: [{ repo: 'tdrml/the-house-knows' }],
    seriesBible: 'This is a duology about memory.',
  };

  it('accepts a valid series config', () => {
    const result = SeriesConfigSchema.safeParse(validSeriesConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.bookNumber).toBe(2);
      expect(result.data.previousBooks).toHaveLength(1);
      expect(result.data.previousBooks[0]!.repo).toBe('tdrml/the-house-knows');
    }
  });

  it('accepts bookNumber of 3 or higher', () => {
    const result = SeriesConfigSchema.safeParse({ ...validSeriesConfig, bookNumber: 5 });
    expect(result.success).toBe(true);
  });

  it('rejects bookNumber of 1 (standalone books have no series config)', () => {
    const result = SeriesConfigSchema.safeParse({ ...validSeriesConfig, bookNumber: 1 });
    expect(result.success).toBe(false);
  });

  it('rejects bookNumber of 0', () => {
    const result = SeriesConfigSchema.safeParse({ ...validSeriesConfig, bookNumber: 0 });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer bookNumber', () => {
    const result = SeriesConfigSchema.safeParse({ ...validSeriesConfig, bookNumber: 2.5 });
    expect(result.success).toBe(false);
  });

  it('rejects empty previousBooks array', () => {
    const result = SeriesConfigSchema.safeParse({ ...validSeriesConfig, previousBooks: [] });
    expect(result.success).toBe(false);
  });

  it('accepts multiple previous books', () => {
    const result = SeriesConfigSchema.safeParse({
      ...validSeriesConfig,
      bookNumber: 3,
      previousBooks: [
        { repo: 'tdrml/book-one' },
        { repo: 'tdrml/book-two' },
      ],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.previousBooks).toHaveLength(2);
    }
  });

  it('rejects empty repo string', () => {
    const result = SeriesConfigSchema.safeParse({
      ...validSeriesConfig,
      previousBooks: [{ repo: '' }],
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty seriesBible', () => {
    const result = SeriesConfigSchema.safeParse({ ...validSeriesConfig, seriesBible: '' });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// ProjectConfigSchema — series field
// ---------------------------------------------------------------------------

describe('ProjectConfigSchema — series field', () => {
  const validSeriesConfig = {
    bookNumber: 2,
    previousBooks: [{ repo: 'tdrml/the-house-knows' }],
    seriesBible: 'This is a duology about memory.',
  };

  it('accepts a project config without series (standalone book)', () => {
    const result = ProjectConfigSchema.safeParse(validProjectConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.series).toBeUndefined();
    }
  });

  it('accepts a project config with valid series', () => {
    const result = ProjectConfigSchema.safeParse({
      ...validProjectConfig,
      series: validSeriesConfig,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.series?.bookNumber).toBe(2);
      expect(result.data.series?.previousBooks).toHaveLength(1);
    }
  });

  it('rejects a project config with invalid series', () => {
    const result = ProjectConfigSchema.safeParse({
      ...validProjectConfig,
      series: { bookNumber: 1 },
    });
    expect(result.success).toBe(false);
  });

  it('validates series config through validateProjectConfig', () => {
    const result = validateProjectConfig({
      ...validProjectConfig,
      series: validSeriesConfig,
    });
    expect(result.series?.bookNumber).toBe(2);
    expect(result.series?.seriesBible).toBe('This is a duology about memory.');
  });

  it('validateProjectConfig throws for invalid series config', () => {
    expect(() =>
      validateProjectConfig({
        ...validProjectConfig,
        series: { bookNumber: 0, previousBooks: [], seriesBible: '' },
      }),
    ).toThrow(ZodError);
  });
});
