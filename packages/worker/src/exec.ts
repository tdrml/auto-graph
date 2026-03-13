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
 * Like {@link spawn} but captures both stdout and stderr so the entrypoint can
 * detect rate-limit errors from the Claude CLI. Both streams are echoed to the
 * container's own stdout/stderr so they still appear in CloudWatch.
 */
export function spawnWithStderr(
  cmd: string,
  args: string[],
  options?: ExecOptions,
): { exitCode: number; stderr: string; stdout: string } {
  const result = spawnSync(cmd, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 10 * 1024 * 1024, // 10 MB per stream
    ...options,
  });

  const stdout = result.stdout?.toString() ?? '';
  const stderr = result.stderr?.toString() ?? '';
  // Echo both streams so they still appear in CloudWatch
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);

  if (result.error) {
    console.error(`[spawn] ${cmd} error:`, result.error.message);
  }
  if (result.signal) {
    console.error(`[spawn] ${cmd} killed by signal: ${result.signal}`);
  }

  return { exitCode: result.status ?? 1, stderr, stdout };
}
