import { z } from 'zod';

export enum ProjectType {
  NOVEL = 'NOVEL',
  NOVELLA = 'NOVELLA',
  SHORT_STORY_COLLECTION = 'SHORT_STORY_COLLECTION',
  NON_FICTION = 'NON_FICTION',
}

export const StyleSchema = z.object({
  voice: z.string().min(1, 'voice must not be empty'),
  tense: z.enum(['past', 'present'], {
    errorMap: () => ({ message: "tense must be 'past' or 'present'" }),
  }),
  pov: z.enum(['first', 'third-limited', 'third-omniscient', 'multiple'], {
    errorMap: () => ({
      message:
        "pov must be one of 'first', 'third-limited', 'third-omniscient', or 'multiple'",
    }),
  }),
});

export const PreviousBookSchema = z.object({
  repo: z.string().min(1, 'repo must not be empty (use "owner/repo" format)'),
});

export const SeriesConfigSchema = z.object({
  bookNumber: z
    .number()
    .int('bookNumber must be an integer')
    .min(2, 'bookNumber must be at least 2 (Book 1 has no series config)'),
  previousBooks: z
    .array(PreviousBookSchema)
    .min(1, 'at least one previous book is required'),
  seriesBible: z.string().min(1, 'seriesBible must not be empty'),
});

export const ProjectConfigSchema = z.object({
  projectId: z.string().min(1, 'projectId must not be empty'),
  projectType: z.nativeEnum(ProjectType, {
    errorMap: () => ({
      message: `projectType must be one of: ${Object.values(ProjectType).join(', ')}`,
    }),
  }),
  title: z.string().min(1, 'title must not be empty'),
  author: z
    .string()
    .min(1, 'author must not be empty')
    .default('Quinn Halbrook'),
  premise: z.string().min(1, 'premise must not be empty'),
  genre: z.string().min(1, 'genre must not be empty'),
  targetWordCount: z
    .number()
    .int('targetWordCount must be an integer')
    .positive('targetWordCount must be positive'),
  chapterCount: z
    .number()
    .int('chapterCount must be an integer')
    .positive('chapterCount must be positive'),
  style: StyleSchema,
  maxRevisionRounds: z
    .number()
    .int('maxRevisionRounds must be an integer')
    .positive('maxRevisionRounds must be positive')
    .default(5),
  concurrencyLimit: z
    .number()
    .int('concurrencyLimit must be an integer')
    .positive('concurrencyLimit must be positive')
    .default(1),
  series: SeriesConfigSchema.optional(),
});

export const EnvironmentConfigSchema = z.object({
  AWS_REGION: z.string().min(1, 'AWS_REGION is required'),
  DYNAMODB_TABLE_PREFIX: z.string().min(1, 'DYNAMODB_TABLE_PREFIX is required'),
  SQS_QUEUE_URL_PREFIX: z.string().min(1, 'SQS_QUEUE_URL_PREFIX is required'),
  ECS_CLUSTER_ARN: z.string().min(1, 'ECS_CLUSTER_ARN is required'),
  ECS_SUBNETS: z.string().min(1, 'ECS_SUBNETS is required'),
  ECS_SECURITY_GROUPS: z.string().min(1, 'ECS_SECURITY_GROUPS is required'),
  GITHUB_TOKEN: z.string().min(1, 'GITHUB_TOKEN is required'),
  GITHUB_ORG: z.string().min(1, 'GITHUB_ORG is required'),
  ORCHESTRATION_REPO: z.string().min(1, 'ORCHESTRATION_REPO is required'),
  LOG_LEVEL: z
    .enum(['debug', 'info', 'warn', 'error'], {
      errorMap: () => ({
        message: "LOG_LEVEL must be one of: 'debug', 'info', 'warn', 'error'",
      }),
    })
    .default('info'),
});
