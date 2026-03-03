import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

export async function prepare(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the editor worker');
  }

  // Fetch and check out the chapter PR branch
  spawn('git', ['fetch', 'origin', branchName], { cwd: repoDir });
  spawn('git', ['checkout', branchName], { cwd: repoDir });
}

export async function finalize(repoDir: string, env: WorkerEnv): Promise<void> {
  const prNumber = env.PR_NUMBER;
  if (!prNumber) {
    throw new Error('PR_NUMBER is required for the editor worker');
  }

  // Submit the PR review as a comment (Claude's output is already committed)
  spawn('gh', ['pr', 'review', prNumber, '--comment', '--body', 'Editorial review complete.'], {
    cwd: repoDir,
  });
}
