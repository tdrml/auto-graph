import { execSync, spawnSync } from 'node:child_process';

type ExecOptions = { cwd?: string; env?: Record<string, string | undefined> };

export function exec(cmd: string, options?: ExecOptions): void {
  execSync(cmd, { stdio: 'inherit', ...options });
}

export function spawn(cmd: string, args: string[], options?: ExecOptions): number {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  return result.status ?? 1;
}
