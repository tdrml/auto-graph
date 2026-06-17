import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { WorkerEnv, WorkerModule } from './types.js';
import { exec, spawn, spawnWithStderr } from './exec.js';

const REQUIRED_ENV_VARS = [
  'REPO_NAME',
  'GITHUB_TOKEN',
  'GITHUB_ORG',
  'WORKER_TYPE',
  'PROJECT_ID',
] as const;

export function parseEnv(): WorkerEnv {
  for (const key of REQUIRED_ENV_VARS) {
    if (!process.env[key]) {
      throw new Error(`Missing required environment variable: ${key}`);
    }
  }

  // SYSTEM_PROMPT can be provided directly or fetched from DynamoDB via RUN_ID
  if (!process.env['SYSTEM_PROMPT'] && !process.env['RUN_ID']) {
    throw new Error('Either SYSTEM_PROMPT or RUN_ID must be set');
  }

  return {
    SYSTEM_PROMPT: process.env['SYSTEM_PROMPT'] ?? '',
    REPO_NAME: process.env['REPO_NAME']!,
    GITHUB_TOKEN: process.env['GITHUB_TOKEN']!,
    GITHUB_ORG: process.env['GITHUB_ORG']!,
    WORKER_TYPE: process.env['WORKER_TYPE']!,
    PROJECT_ID: process.env['PROJECT_ID']!,
    RUN_ID: process.env['RUN_ID'],
    AWS_REGION: process.env['AWS_REGION'],
    DYNAMODB_TABLE_PREFIX: process.env['DYNAMODB_TABLE_PREFIX'],
    CHAPTER_NUMBER: process.env['CHAPTER_NUMBER'],
    BRANCH_NAME: process.env['BRANCH_NAME'],
    PR_NUMBER: process.env['PR_NUMBER'],
    ISSUE_NUMBER: process.env['ISSUE_NUMBER'],
    DRY_RUN: process.env['DRY_RUN'],
  };
}

export async function resolveSystemPrompt(env: WorkerEnv): Promise<string> {
  if (env.SYSTEM_PROMPT) {
    return decodeSystemPrompt(env.SYSTEM_PROMPT);
  }

  // Fetch from DynamoDB
  if (!env.RUN_ID || !env.AWS_REGION || !env.DYNAMODB_TABLE_PREFIX) {
    throw new Error('RUN_ID, AWS_REGION, and DYNAMODB_TABLE_PREFIX are required to fetch prompt from DynamoDB');
  }

  const { createDynamoClient, TaskOutputService } = await import('@auto-graph/core');
  const client = createDynamoClient(env.AWS_REGION);
  const service = new TaskOutputService(client, env.DYNAMODB_TABLE_PREFIX);
  const outputs = await service.getByRun(env.RUN_ID);
  const promptOutput = outputs.find((o) => o.outputType === 'system-prompt');

  if (!promptOutput) {
    throw new Error(`No system-prompt found in task outputs for run ${env.RUN_ID}`);
  }

  return promptOutput.content;
}

export async function loadWorker(workerType: string): Promise<WorkerModule> {
  const loaders: Record<string, () => Promise<WorkerModule>> = {
    outliner: () => import('./workers/outliner.js') as Promise<WorkerModule>,
    planner: () => import('./workers/planner.js') as Promise<WorkerModule>,
    writer: () => import('./workers/writer.js') as Promise<WorkerModule>,
    editor: () => import('./workers/editor.js') as Promise<WorkerModule>,
    reviser: () => import('./workers/reviser.js') as Promise<WorkerModule>,
    'continuity-checker': () =>
      import('./workers/continuity-checker.js') as Promise<WorkerModule>,
    auditor: () => import('./workers/auditor.js') as Promise<WorkerModule>,
    fixer: () => import('./workers/continuity-fixer.js') as Promise<WorkerModule>,
  };

  const loader = loaders[workerType];
  if (!loader) {
    throw new Error(`Unknown worker type: ${workerType}`);
  }

  return loader();
}

export function configureGit(): void {
  exec('git config --global user.name "auto-graph-bot"');
  exec('git config --global user.email "auto-graph-bot@noreply"');
}

export function authenticateGitHub(_token: string): void {
  // gh CLI automatically uses the GITHUB_TOKEN env var (injected by ECS
  // Secrets Manager), so explicit login is unnecessary. Verify it works.
  const result = spawnSync('gh', ['auth', 'status'], {
    stdio: ['pipe', 'inherit', 'inherit'],
    env: process.env as Record<string, string>,
  });
  if (result.status !== 0) {
    throw new Error(`gh auth status check failed with exit code ${result.status}`);
  }
}

export function cloneRepo(org: string, repoName: string, token: string, destDir: string): void {
  const repoUrl = `https://x-access-token:${token}@github.com/${org}/${repoName}.git`;
  const exitCode = spawn('git', ['clone', repoUrl, destDir]);
  if (exitCode !== 0) {
    throw new Error(`git clone failed with exit code ${exitCode}`);
  }
}

export function decodeSystemPrompt(base64Prompt: string): string {
  return Buffer.from(base64Prompt, 'base64').toString('utf-8');
}

/**
 * Regex patterns that indicate the Claude CLI failed due to a rate or usage
 * limit rather than an application-level error. When matched, the entrypoint
 * exits with {@link RATE_LIMIT_EXIT_CODE} so the reconcile handler can
 * activate the circuit breaker.
 */
const RATE_LIMIT_PATTERNS = [
  /rate.?limit/i,
  /usage.?limit/i,
  /(session|weekly|monthly|daily).?limit/i,
  /hit your .{0,40}limit/i,
  /quota.?exceeded/i,
  /too many requests/i,
  /\b429\b/,
  /out of .* usage/i,
];

/** Exit code signalling a rate/usage limit (distinct from generic failure). */
export const RATE_LIMIT_EXIT_CODE = 10;

/**
 * Parses the reset time the Claude CLI prints alongside limit errors, e.g.
 * "You've hit your session limit · resets 12:40pm (UTC)" or
 * "You're out of extra usage · resets 3am (UTC)". Returns the next UTC
 * occurrence of that wall-clock time as an ISO-8601 string, or undefined
 * when no reset time is present.
 */
export function parseResetTime(output: string, now: Date = new Date()): string | undefined {
  const match = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(UTC\)/i.exec(output);
  if (!match) return undefined;

  let hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3]!.toLowerCase();

  if (hours < 1 || hours > 12 || minutes > 59) return undefined;
  if (meridiem === 'pm' && hours !== 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;

  const reset = new Date(now);
  reset.setUTCHours(hours, minutes, 0, 0);
  if (reset <= now) {
    reset.setUTCDate(reset.getUTCDate() + 1);
  }
  return reset.toISOString();
}

export interface RunClaudeResult {
  exitCode: number;
  /** Set when a rate/usage limit was detected and the output named a reset time. */
  rateLimitResetAt?: string;
}

/**
 * Resolves the Claude model for this worker. Tries SSM first
 * (`/auto-graph/worker-model/{workerType}`, tunable at runtime without
 * redeploy), then `CLAUDE_MODEL` env var, then falls back to the bare `opus`
 * alias which resolves to the latest Opus on the Anthropic API.
 */
export async function resolveClaudeModel(workerType: string): Promise<string> {
  const paramName = `/auto-graph/worker-model/${workerType}`;
  try {
    const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm');
    const client = new SSMClient({});
    const res = await client.send(new GetParameterCommand({ Name: paramName }));
    const value = res.Parameter?.Value?.trim();
    if (value) return value;
  } catch (err) {
    console.warn(
      `[entrypoint] SSM lookup failed for ${paramName}, falling back: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return process.env['CLAUDE_MODEL'] ?? 'opus';
}

/** Effort levels accepted by the Claude CLI's `--effort` flag. */
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * Resolves the reasoning effort for this worker. Tries SSM first
 * (`/auto-graph/worker-effort/{workerType}`, tunable at runtime without
 * redeploy), then the `CLAUDE_EFFORT` env var. Returns `undefined` when unset
 * or invalid, in which case the CLI applies its own default (xhigh on Opus) —
 * so omitting the flag preserves current behavior. Invalid values are ignored
 * (warned, not fatal) to keep a typo in SSM from failing every run.
 */
export async function resolveClaudeEffort(workerType: string): Promise<string | undefined> {
  const paramName = `/auto-graph/worker-effort/${workerType}`;
  let value: string | undefined;
  try {
    const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm');
    const client = new SSMClient({});
    const res = await client.send(new GetParameterCommand({ Name: paramName }));
    value = res.Parameter?.Value?.trim();
  } catch (err) {
    console.warn(
      `[entrypoint] SSM lookup failed for ${paramName}, falling back: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  value = value || process.env['CLAUDE_EFFORT'];
  if (!value) return undefined;

  const normalized = value.trim().toLowerCase();
  if (!VALID_EFFORTS.has(normalized)) {
    console.warn(
      `[entrypoint] Ignoring invalid effort "${value}" (expected one of ${[...VALID_EFFORTS].join(', ')})`,
    );
    return undefined;
  }
  return normalized;
}

export function runClaude(systemPrompt: string, cwd: string, model?: string, effort?: string): RunClaudeResult {
  // Write the prompt to a temp file and pipe it via stdin to avoid E2BIG
  // when the prompt + environment variables exceed the OS argument-list
  // limit (~128 KB stack-size dependent).
  const promptFile = join(cwd, '.claude-prompt.txt');
  writeFileSync(promptFile, systemPrompt, 'utf-8');

  const resolvedModel = model ?? process.env['CLAUDE_MODEL'] ?? 'opus';
  const effortFlag = effort ? ` --effort ${effort}` : '';
  const stdoutCapture = join(tmpdir(), `ag-stdout-${Date.now()}.log`);

  // Use tee to stream stdout in real-time to CloudWatch while capturing a
  // copy for rate-limit pattern matching. PIPESTATUS preserves claude's exit
  // code despite the pipeline.
  const { exitCode, stderr } = spawnWithStderr(
    'bash',
    ['-c', `cat "${promptFile}" | claude -p --dangerously-skip-permissions --model ${resolvedModel}${effortFlag} | tee "${stdoutCapture}"; exit \${PIPESTATUS[1]}`],
    { cwd, env: { ...process.env } },
  );

  let stdout = '';
  try { stdout = readFileSync(stdoutCapture, 'utf-8'); } catch { /* may not exist */ }
  try { unlinkSync(stdoutCapture); } catch { /* ignore */ }

  const combined = `${stderr}\n${stdout}`;
  if (exitCode !== 0 && RATE_LIMIT_PATTERNS.some((p) => p.test(combined))) {
    console.error('[entrypoint] Detected rate/usage limit in Claude CLI output');
    const rateLimitResetAt = parseResetTime(combined);
    return rateLimitResetAt
      ? { exitCode: RATE_LIMIT_EXIT_CODE, rateLimitResetAt }
      : { exitCode: RATE_LIMIT_EXIT_CODE };
  }

  return { exitCode };
}

/**
 * Best-effort persistence of the CLI-reported reset time so the reconcile
 * handler can size the circuit-breaker backoff to the actual reset instead
 * of guessing exponentially. Failures are logged and swallowed — the
 * rate-limit exit code alone still drives the breaker.
 */
export async function saveResetHint(env: WorkerEnv, resetAt: string): Promise<void> {
  if (!env.RUN_ID || !env.AWS_REGION || !env.DYNAMODB_TABLE_PREFIX) return;
  try {
    const { createDynamoClient, TaskOutputService } = await import('@auto-graph/core');
    const client = createDynamoClient(env.AWS_REGION);
    const service = new TaskOutputService(client, env.DYNAMODB_TABLE_PREFIX);
    await service.save({
      runId: env.RUN_ID,
      outputType: 'rate-limit-reset',
      projectId: env.PROJECT_ID,
      content: resetAt,
      contentLength: resetAt.length,
      createdAt: new Date().toISOString(),
    });
    console.log(`[entrypoint] Saved rate-limit reset hint: ${resetAt}`);
  } catch (err) {
    console.warn(
      `[entrypoint] Failed to save rate-limit reset hint: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function main(): Promise<void> {
  const env = parseEnv();

  configureGit();
  authenticateGitHub(env.GITHUB_TOKEN);

  const repoDir = join(tmpdir(), `ag-worker-${env.PROJECT_ID}-${Date.now()}`);
  cloneRepo(env.GITHUB_ORG, env.REPO_NAME, env.GITHUB_TOKEN, repoDir);

  const worker = await loadWorker(env.WORKER_TYPE);
  await worker.prepare(repoDir, env);

  const systemPrompt = await resolveSystemPrompt(env);
  console.log(`[entrypoint] System prompt resolved (${systemPrompt.length} chars)`);

  let exitCode = 0;

  if (env.DRY_RUN === 'true') {
    console.log('[dry-run] Skipping Claude invocation');
  } else {
    const model = await resolveClaudeModel(env.WORKER_TYPE);
    const effort = await resolveClaudeEffort(env.WORKER_TYPE);
    console.log(`[entrypoint] Launching Claude CLI (model=${model}, effort=${effort ?? 'default'}, cwd=${repoDir})`);
    const result = runClaude(systemPrompt, repoDir, model, effort);
    exitCode = result.exitCode;
    console.log(`[entrypoint] Claude CLI exited with code ${exitCode}`);

    if (result.exitCode === RATE_LIMIT_EXIT_CODE && result.rateLimitResetAt) {
      await saveResetHint(env, result.rateLimitResetAt);
    }
  }

  if (exitCode === 0) {
    await worker.finalize(repoDir, env);
  } else {
    console.error(`[entrypoint] Worker ${env.WORKER_TYPE} failed with exit code ${exitCode}`);
  }

  // Small delay to let CloudWatch flush logs before the container exits
  await new Promise((resolve) => setTimeout(resolve, 2000));
  process.exit(exitCode);
}

// Run main only when executed directly (not imported in tests)
const isMain = process.argv[1]?.endsWith('entrypoint.js') === true;
if (isMain) {
  main().catch(async (err: unknown) => {
    console.error('[entrypoint] Fatal error:', err);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    process.exit(1);
  });
}
