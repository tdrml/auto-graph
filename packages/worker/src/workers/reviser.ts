import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

export async function prepare(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the reviser worker');
  }

  // Fetch and check out the existing chapter PR branch
  spawn('git', ['fetch', 'origin', branchName], { cwd: repoDir });
  spawn('git', ['checkout', branchName], { cwd: repoDir });
}

export async function finalize(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Claude pushes revised content to the branch directly; no additional steps needed
}
