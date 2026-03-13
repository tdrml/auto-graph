import { execSync, spawnSync } from 'node:child_process';

type ExecOptions = { cwd?: string; env?: Record<string, string | undefined> };

export function exec(cmd: string, options?: ExecOptions): void {
  execSync(cmd, { stdio: 'inherit', ...options });
}

export function spawn(cmd: string, args: string[], options?: ExecOptions): number {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.error) {
    console.error(`[spawn] ${cmd} error:`, result.error.message);
  }
  if (result.signal) {
    console.error(`[spawn] ${cmd} killed by signal: ${result.signal}`);
  }
  return result.status ?? 1;
}

/**
 * Like {@link spawn} but captures stderr while streaming stdout to the
 * container's stdout (for CloudWatch). Used by the entrypoint to detect
 * rate-limit errors from the Claude CLI.
 */
export function spawnWithStderr(
  cmd: string,
  args: string[],
  options?: ExecOptions,
): { exitCode: number; stderr: string } {
  const result = spawnSync(cmd, args, {
    stdio: ['pipe', 'inherit', 'pipe'],
    maxBuffer: 10 * 1024 * 1024, // 10 MB for stderr
    ...options,
  });

  const stderr = result.stderr?.toString() ?? '';
  // Echo stderr to the container's stderr so it still appears in CloudWatch
  if (stderr) process.stderr.write(stderr);

  if (result.error) {
    console.error(`[spawn] ${cmd} error:`, result.error.message);
  }
  if (result.signal) {
    console.error(`[spawn] ${cmd} killed by signal: ${result.signal}`);
  }

  return { exitCode: result.status ?? 1, stderr };
}
