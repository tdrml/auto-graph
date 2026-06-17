import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../exec.js', () => ({
  exec: vi.fn(),
  spawn: vi.fn().mockReturnValue(0),
  spawnWithStderr: vi.fn().mockReturnValue({ exitCode: 0, stderr: '' }),
}));

vi.mock('node:child_process', () => ({
  spawnSync: vi.fn().mockReturnValue({ status: 0 }),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeFileSync: vi.fn(),
    readFileSync: vi.fn().mockReturnValue(''),
    unlinkSync: vi.fn(),
  };
});

const { mockGetByRun, mockCreateDynamoClient, MockTaskOutputService, mockTaskOutputServiceInstance } = vi.hoisted(() => {
  const mockGetByRun = vi.fn();
  const mockTaskOutputServiceInstance = { getByRun: mockGetByRun };
  const mockCreateDynamoClient = vi.fn().mockReturnValue({});
  const MockTaskOutputService = vi.fn().mockReturnValue(mockTaskOutputServiceInstance);
  return { mockGetByRun, mockTaskOutputServiceInstance, mockCreateDynamoClient, MockTaskOutputService };
});

vi.mock('@auto-graph/core', () => ({
  createDynamoClient: mockCreateDynamoClient,
  TaskOutputService: MockTaskOutputService,
}));

const { mockSsmSend, MockSSMClient, MockGetParameterCommand } = vi.hoisted(() => {
  const mockSsmSend = vi.fn();
  const MockSSMClient = vi.fn().mockImplementation(() => ({ send: mockSsmSend }));
  const MockGetParameterCommand = vi.fn().mockImplementation((input: unknown) => ({ input }));
  return { mockSsmSend, MockSSMClient, MockGetParameterCommand };
});

vi.mock('@aws-sdk/client-ssm', () => ({
  SSMClient: MockSSMClient,
  GetParameterCommand: MockGetParameterCommand,
}));

vi.mock('../workers/outliner.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../workers/planner.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../workers/writer.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../workers/editor.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../workers/reviser.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../workers/continuity-checker.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../workers/auditor.js', () => ({
  prepare: vi.fn().mockResolvedValue(undefined),
  finalize: vi.fn().mockResolvedValue(undefined),
}));

import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { exec, spawn, spawnWithStderr } from '../exec.js';
import {
  parseEnv,
  loadWorker,
  configureGit,
  authenticateGitHub,
  cloneRepo,
  decodeSystemPrompt,
  resolveSystemPrompt,
  resolveClaudeModel,
  resolveClaudeEffort,
  runClaude,
  parseResetTime,
} from '../entrypoint.js';

const baseEnv: Record<string, string> = {
  SYSTEM_PROMPT: Buffer.from('hello world').toString('base64'),
  REPO_NAME: 'my-novel',
  GITHUB_TOKEN: 'ghp_test123',
  GITHUB_ORG: 'test-org',
  WORKER_TYPE: 'writer',
  PROJECT_ID: 'proj-001',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetByRun.mockReset();
  mockSsmSend.mockReset();
  mockCreateDynamoClient.mockReturnValue({});
  MockTaskOutputService.mockReturnValue(mockTaskOutputServiceInstance);

  for (const key of Object.keys(process.env)) {
    if (key in baseEnv || key === 'RUN_ID' || key === 'CHAPTER_NUMBER' || key === 'BRANCH_NAME' || key === 'PR_NUMBER' || key === 'DRY_RUN' || key === 'AWS_REGION' || key === 'DYNAMODB_TABLE_PREFIX' || key === 'CLAUDE_MODEL' || key === 'CLAUDE_EFFORT') {
      delete process.env[key];
    }
  }

  for (const [key, value] of Object.entries(baseEnv)) {
    process.env[key] = value;
  }
});

// ---------------------------------------------------------------------------
// parseEnv
// ---------------------------------------------------------------------------

describe('parseEnv', () => {
  it('returns all required env vars', () => {
    const env = parseEnv();

    expect(env.SYSTEM_PROMPT).toBe(baseEnv['SYSTEM_PROMPT']);
    expect(env.REPO_NAME).toBe('my-novel');
    expect(env.GITHUB_TOKEN).toBe('ghp_test123');
    expect(env.GITHUB_ORG).toBe('test-org');
    expect(env.WORKER_TYPE).toBe('writer');
    expect(env.PROJECT_ID).toBe('proj-001');
  });

  it('includes optional vars when set', () => {
    process.env['RUN_ID'] = 'run-123';
    process.env['CHAPTER_NUMBER'] = '05';
    process.env['BRANCH_NAME'] = 'chapter-05';
    process.env['PR_NUMBER'] = '42';
    process.env['DRY_RUN'] = 'true';

    const env = parseEnv();

    expect(env.RUN_ID).toBe('run-123');
    expect(env.CHAPTER_NUMBER).toBe('05');
    expect(env.BRANCH_NAME).toBe('chapter-05');
    expect(env.PR_NUMBER).toBe('42');
    expect(env.DRY_RUN).toBe('true');
  });

  it('throws when both SYSTEM_PROMPT and RUN_ID are missing', () => {
    delete process.env['SYSTEM_PROMPT'];
    delete process.env['RUN_ID'];
    expect(() => parseEnv()).toThrow('Either SYSTEM_PROMPT or RUN_ID must be set');
  });

  it('accepts RUN_ID when SYSTEM_PROMPT is missing', () => {
    delete process.env['SYSTEM_PROMPT'];
    process.env['RUN_ID'] = 'run-123';
    const env = parseEnv();
    expect(env.SYSTEM_PROMPT).toBe('');
    expect(env.RUN_ID).toBe('run-123');
  });

  it('throws when REPO_NAME is missing', () => {
    delete process.env['REPO_NAME'];
    expect(() => parseEnv()).toThrow('Missing required environment variable: REPO_NAME');
  });

  it('throws when GITHUB_TOKEN is missing', () => {
    delete process.env['GITHUB_TOKEN'];
    expect(() => parseEnv()).toThrow('Missing required environment variable: GITHUB_TOKEN');
  });

  it('throws when GITHUB_ORG is missing', () => {
    delete process.env['GITHUB_ORG'];
    expect(() => parseEnv()).toThrow('Missing required environment variable: GITHUB_ORG');
  });

  it('throws when WORKER_TYPE is missing', () => {
    delete process.env['WORKER_TYPE'];
    expect(() => parseEnv()).toThrow('Missing required environment variable: WORKER_TYPE');
  });

  it('throws when PROJECT_ID is missing', () => {
    delete process.env['PROJECT_ID'];
    expect(() => parseEnv()).toThrow('Missing required environment variable: PROJECT_ID');
  });
});

// ---------------------------------------------------------------------------
// loadWorker
// ---------------------------------------------------------------------------

describe('loadWorker', () => {
  it('loads the outliner worker', async () => {
    const worker = await loadWorker('outliner');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('loads the planner worker', async () => {
    const worker = await loadWorker('planner');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('loads the writer worker', async () => {
    const worker = await loadWorker('writer');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('loads the editor worker', async () => {
    const worker = await loadWorker('editor');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('loads the reviser worker', async () => {
    const worker = await loadWorker('reviser');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('loads the continuity-checker worker', async () => {
    const worker = await loadWorker('continuity-checker');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('loads the auditor worker', async () => {
    const worker = await loadWorker('auditor');
    expect(typeof worker.prepare).toBe('function');
    expect(typeof worker.finalize).toBe('function');
  });

  it('throws for unknown worker type', async () => {
    await expect(loadWorker('unknown')).rejects.toThrow('Unknown worker type: unknown');
  });
});

// ---------------------------------------------------------------------------
// configureGit
// ---------------------------------------------------------------------------

describe('configureGit', () => {
  it('sets git user name to auto-graph-bot', () => {
    configureGit();
    expect(vi.mocked(exec)).toHaveBeenCalledWith(
      'git config --global user.name "auto-graph-bot"',
    );
  });

  it('sets git user email to auto-graph-bot@noreply', () => {
    configureGit();
    expect(vi.mocked(exec)).toHaveBeenCalledWith(
      'git config --global user.email "auto-graph-bot@noreply"',
    );
  });
});

// ---------------------------------------------------------------------------
// authenticateGitHub
// ---------------------------------------------------------------------------

describe('authenticateGitHub', () => {
  it('runs gh auth status to verify token', () => {
    authenticateGitHub('ghp_mytoken');
    expect(vi.mocked(spawnSync)).toHaveBeenCalledWith(
      'gh',
      ['auth', 'status'],
      expect.objectContaining({ stdio: ['pipe', 'inherit', 'inherit'] }),
    );
  });

  it('throws when gh auth status fails', () => {
    vi.mocked(spawnSync).mockReturnValueOnce({ status: 1 } as ReturnType<typeof spawnSync>);
    expect(() => authenticateGitHub('ghp_mytoken')).toThrow('gh auth status check failed with exit code 1');
  });
});

// ---------------------------------------------------------------------------
// cloneRepo
// ---------------------------------------------------------------------------

describe('cloneRepo', () => {
  it('clones the repository using the token-authenticated URL without shell interpolation', () => {
    cloneRepo('my-org', 'my-repo', 'ghp_tok', '/tmp/dest');
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'git',
      ['clone', 'https://x-access-token:ghp_tok@github.com/my-org/my-repo.git', '/tmp/dest'],
    );
  });

  it('throws when git clone fails', () => {
    vi.mocked(spawn).mockReturnValueOnce(1);
    expect(() => cloneRepo('my-org', 'my-repo', 'ghp_tok', '/tmp/dest')).toThrow('git clone failed with exit code 1');
  });
});

// ---------------------------------------------------------------------------
// decodeSystemPrompt
// ---------------------------------------------------------------------------

describe('decodeSystemPrompt', () => {
  it('decodes a base64-encoded system prompt', () => {
    const original = 'You are a helpful writer. Write chapter 1.';
    const encoded = Buffer.from(original).toString('base64');
    expect(decodeSystemPrompt(encoded)).toBe(original);
  });
});

// ---------------------------------------------------------------------------
// runClaude
// ---------------------------------------------------------------------------

describe('runClaude', () => {
  it('writes prompt to file and pipes to claude via stdin with tee', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 0, stderr: '' });
    const { exitCode } = runClaude('my prompt', '/tmp/repo');
    expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
      '/tmp/repo/.claude-prompt.txt',
      'my prompt',
      'utf-8',
    );
    expect(vi.mocked(spawnWithStderr)).toHaveBeenCalledWith(
      'bash',
      ['-c', expect.stringContaining('claude -p --dangerously-skip-permissions --model opus')],
      expect.objectContaining({ cwd: '/tmp/repo' }),
    );
    // Verify tee is in the command for real-time streaming + capture
    const cmd = vi.mocked(spawnWithStderr).mock.calls[0]![1][1];
    expect(cmd).toContain('| tee');
    expect(cmd).toContain('PIPESTATUS');
    expect(exitCode).toBe(0);
  });

  it('returns the exit code from claude', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 1, stderr: '' });
    const { exitCode } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(1);
  });

  it('returns RATE_LIMIT_EXIT_CODE when stderr contains rate limit patterns', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({
      exitCode: 1,
      stderr: 'Error: rate limit exceeded for this account',
    });
    const { exitCode } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(10);
  });

  it('returns RATE_LIMIT_EXIT_CODE and reset time when stdout contains usage limit message', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 1, stderr: '' });
    vi.mocked(readFileSync).mockReturnValueOnce("You're out of extra usage · resets 3am (UTC)");
    const { exitCode, rateLimitResetAt } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(10);
    expect(rateLimitResetAt).toMatch(/T03:00:00/);
  });

  it('returns RATE_LIMIT_EXIT_CODE and reset time when stdout contains session limit message', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 1, stderr: '' });
    vi.mocked(readFileSync).mockReturnValueOnce("You've hit your session limit · resets 7:40am (UTC)");
    const { exitCode, rateLimitResetAt } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(10);
    expect(rateLimitResetAt).toMatch(/T07:40:00/);
  });

  it('returns RATE_LIMIT_EXIT_CODE and reset time when stdout contains weekly limit message', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 1, stderr: '' });
    vi.mocked(readFileSync).mockReturnValueOnce("You've hit your weekly limit · resets 9am (UTC)");
    const { exitCode, rateLimitResetAt } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(10);
    expect(rateLimitResetAt).toMatch(/T09:00:00/);
  });

  it('returns RATE_LIMIT_EXIT_CODE for an unrecognized "hit your X limit" phrasing', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 1, stderr: '' });
    vi.mocked(readFileSync).mockReturnValueOnce("You've hit your organization spend limit · resets 5pm (UTC)");
    const { exitCode } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(10);
  });

  it('omits reset time when the limit message has none', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({
      exitCode: 1,
      stderr: 'Error: rate limit exceeded for this account',
    });
    const { rateLimitResetAt } = runClaude('my prompt', '/tmp/repo');
    expect(rateLimitResetAt).toBeUndefined();
  });

  it('returns original exit code when neither stream has rate limit pattern', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({
      exitCode: 1,
      stderr: 'Error: some unrelated failure',
    });
    const { exitCode } = runClaude('my prompt', '/tmp/repo');
    expect(exitCode).toBe(1);
  });

  it('uses the model parameter when provided', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 0, stderr: '' });
    runClaude('my prompt', '/tmp/repo', 'sonnet');
    expect(vi.mocked(spawnWithStderr)).toHaveBeenCalledWith(
      'bash',
      ['-c', expect.stringContaining('--model sonnet')],
      expect.anything(),
    );
  });

  it('falls back to CLAUDE_MODEL env when no parameter passed', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 0, stderr: '' });
    process.env['CLAUDE_MODEL'] = 'claude-opus-4-7';
    runClaude('my prompt', '/tmp/repo');
    expect(vi.mocked(spawnWithStderr)).toHaveBeenCalledWith(
      'bash',
      ['-c', expect.stringContaining('--model claude-opus-4-7')],
      expect.anything(),
    );
  });

  it('appends the --effort flag when effort is provided', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 0, stderr: '' });
    runClaude('my prompt', '/tmp/repo', 'opus', 'high');
    expect(vi.mocked(spawnWithStderr)).toHaveBeenCalledWith(
      'bash',
      ['-c', expect.stringContaining('--model opus --effort high')],
      expect.anything(),
    );
  });

  it('omits the --effort flag when effort is undefined', () => {
    vi.mocked(spawnWithStderr).mockReturnValue({ exitCode: 0, stderr: '' });
    runClaude('my prompt', '/tmp/repo', 'opus');
    const [, args] = vi.mocked(spawnWithStderr).mock.calls[0]!;
    expect((args as string[])[1]).not.toContain('--effort');
  });
});

// ---------------------------------------------------------------------------
// parseResetTime
// ---------------------------------------------------------------------------

describe('parseResetTime', () => {
  const noon = new Date('2026-06-10T12:00:00.000Z');

  it('parses an am time with minutes later the same day', () => {
    const out = parseResetTime('hit your session limit · resets 7:40am (UTC)', new Date('2026-06-10T03:00:00Z'));
    expect(out).toBe('2026-06-10T07:40:00.000Z');
  });

  it('parses a pm time with minutes', () => {
    expect(parseResetTime('resets 12:40pm (UTC)', noon)).toBe('2026-06-10T12:40:00.000Z');
  });

  it('parses an hour-only time', () => {
    expect(parseResetTime("You're out of extra usage · resets 3pm (UTC)", noon)).toBe('2026-06-10T15:00:00.000Z');
  });

  it('rolls to the next day when the time already passed', () => {
    expect(parseResetTime('resets 3am (UTC)', noon)).toBe('2026-06-11T03:00:00.000Z');
  });

  it('handles 12am as midnight', () => {
    expect(parseResetTime('resets 12am (UTC)', noon)).toBe('2026-06-11T00:00:00.000Z');
  });

  it('returns undefined when no reset time is present', () => {
    expect(parseResetTime('Error: rate limit exceeded', noon)).toBeUndefined();
  });

  it('returns undefined for out-of-range times', () => {
    expect(parseResetTime('resets 13:00pm (UTC)', noon)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// resolveClaudeModel
// ---------------------------------------------------------------------------

describe('resolveClaudeModel', () => {
  it('returns the SSM parameter value when present', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: 'sonnet' } });
    const model = await resolveClaudeModel('planner');
    expect(model).toBe('sonnet');
    expect(MockGetParameterCommand).toHaveBeenCalledWith({ Name: '/auto-graph/worker-model/planner' });
  });

  it('trims whitespace from the SSM value', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: '  haiku\n' } });
    expect(await resolveClaudeModel('editor')).toBe('haiku');
  });

  it('falls back to CLAUDE_MODEL env when SSM returns empty value', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: '' } });
    process.env['CLAUDE_MODEL'] = 'claude-opus-4-7';
    expect(await resolveClaudeModel('writer')).toBe('claude-opus-4-7');
  });

  it('falls back to CLAUDE_MODEL env when SSM throws', async () => {
    mockSsmSend.mockRejectedValueOnce(new Error('ParameterNotFound'));
    process.env['CLAUDE_MODEL'] = 'claude-sonnet-4-6';
    expect(await resolveClaudeModel('writer')).toBe('claude-sonnet-4-6');
  });

  it('falls back to "opus" alias when SSM throws and no env override', async () => {
    mockSsmSend.mockRejectedValueOnce(new Error('AccessDenied'));
    expect(await resolveClaudeModel('outliner')).toBe('opus');
  });

  it('falls back to "opus" alias when SSM returns no Parameter field', async () => {
    mockSsmSend.mockResolvedValueOnce({});
    expect(await resolveClaudeModel('auditor')).toBe('opus');
  });
});

// ---------------------------------------------------------------------------
// resolveClaudeEffort
// ---------------------------------------------------------------------------

describe('resolveClaudeEffort', () => {
  it('returns the SSM parameter value when present', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: 'xhigh' } });
    const effort = await resolveClaudeEffort('writer');
    expect(effort).toBe('xhigh');
    expect(MockGetParameterCommand).toHaveBeenCalledWith({ Name: '/auto-graph/worker-effort/writer' });
  });

  it('trims and lowercases the SSM value', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: '  HIGH\n' } });
    expect(await resolveClaudeEffort('editor')).toBe('high');
  });

  it('ignores an invalid SSM value and returns undefined', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: 'turbo' } });
    expect(await resolveClaudeEffort('planner')).toBeUndefined();
  });

  it('falls back to CLAUDE_EFFORT env when SSM returns empty value', async () => {
    mockSsmSend.mockResolvedValueOnce({ Parameter: { Value: '' } });
    process.env['CLAUDE_EFFORT'] = 'medium';
    expect(await resolveClaudeEffort('continuity-checker')).toBe('medium');
  });

  it('falls back to CLAUDE_EFFORT env when SSM throws', async () => {
    mockSsmSend.mockRejectedValueOnce(new Error('ParameterNotFound'));
    process.env['CLAUDE_EFFORT'] = 'low';
    expect(await resolveClaudeEffort('continuity-checker')).toBe('low');
  });

  it('returns undefined when SSM throws and no env override', async () => {
    mockSsmSend.mockRejectedValueOnce(new Error('AccessDenied'));
    expect(await resolveClaudeEffort('outliner')).toBeUndefined();
  });

  it('returns undefined when neither SSM nor env is set', async () => {
    mockSsmSend.mockResolvedValueOnce({});
    expect(await resolveClaudeEffort('auditor')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// resolveSystemPrompt
// ---------------------------------------------------------------------------

describe('resolveSystemPrompt', () => {
  const baseWorkerEnv = {
    SYSTEM_PROMPT: '',
    REPO_NAME: 'my-novel',
    GITHUB_TOKEN: 'ghp_test123',
    GITHUB_ORG: 'test-org',
    WORKER_TYPE: 'writer',
    PROJECT_ID: 'proj-001',
  };

  it('returns decoded prompt when SYSTEM_PROMPT is set', async () => {
    const original = 'You are a helpful writer.';
    const encoded = Buffer.from(original).toString('base64');
    const env = { ...baseWorkerEnv, SYSTEM_PROMPT: encoded };

    const result = await resolveSystemPrompt(env);

    expect(result).toBe(original);
    expect(mockCreateDynamoClient).not.toHaveBeenCalled();
  });

  it('fetches prompt from DynamoDB when only RUN_ID is set', async () => {
    const env = {
      ...baseWorkerEnv,
      RUN_ID: 'run-abc',
      AWS_REGION: 'us-east-1',
      DYNAMODB_TABLE_PREFIX: 'test',
    };
    mockGetByRun.mockResolvedValueOnce([
      { outputType: 'system-prompt', content: 'fetched prompt content', runId: 'run-abc', projectId: 'proj-001', contentLength: 21, createdAt: '2024-01-01T00:00:00.000Z' },
    ]);

    const result = await resolveSystemPrompt(env);

    expect(mockCreateDynamoClient).toHaveBeenCalledWith('us-east-1');
    expect(MockTaskOutputService).toHaveBeenCalled();
    expect(mockGetByRun).toHaveBeenCalledWith('run-abc');
    expect(result).toBe('fetched prompt content');
  });

  it('throws when no system-prompt output exists in DynamoDB', async () => {
    const env = {
      ...baseWorkerEnv,
      RUN_ID: 'run-xyz',
      AWS_REGION: 'us-east-1',
      DYNAMODB_TABLE_PREFIX: 'test',
    };
    mockGetByRun.mockResolvedValueOnce([
      { outputType: 'other-output', content: 'something else', runId: 'run-xyz', projectId: 'proj-001', contentLength: 14, createdAt: '2024-01-01T00:00:00.000Z' },
    ]);

    await expect(resolveSystemPrompt(env)).rejects.toThrow(
      'No system-prompt found in task outputs for run run-xyz',
    );
  });

  it('throws when RUN_ID is missing and SYSTEM_PROMPT is not set', async () => {
    const env = { ...baseWorkerEnv, AWS_REGION: 'us-east-1', DYNAMODB_TABLE_PREFIX: 'test' };

    await expect(resolveSystemPrompt(env)).rejects.toThrow(
      'RUN_ID, AWS_REGION, and DYNAMODB_TABLE_PREFIX are required to fetch prompt from DynamoDB',
    );
  });

  it('throws when AWS_REGION is missing and SYSTEM_PROMPT is not set', async () => {
    const env = { ...baseWorkerEnv, RUN_ID: 'run-abc', DYNAMODB_TABLE_PREFIX: 'test' };

    await expect(resolveSystemPrompt(env)).rejects.toThrow(
      'RUN_ID, AWS_REGION, and DYNAMODB_TABLE_PREFIX are required to fetch prompt from DynamoDB',
    );
  });

  it('throws when DYNAMODB_TABLE_PREFIX is missing and SYSTEM_PROMPT is not set', async () => {
    const env = { ...baseWorkerEnv, RUN_ID: 'run-abc', AWS_REGION: 'us-east-1' };

    await expect(resolveSystemPrompt(env)).rejects.toThrow(
      'RUN_ID, AWS_REGION, and DYNAMODB_TABLE_PREFIX are required to fetch prompt from DynamoDB',
    );
  });
});
