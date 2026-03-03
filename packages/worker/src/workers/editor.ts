import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

export async function prepare(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the editor worker');
  }

  // Fetch and check out the chapter PR branch
  let exitCode = spawn('git', ['fetch', 'origin', branchName], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git fetch origin ${branchName} failed with exit code ${exitCode}`);
  }
  exitCode = spawn('git', ['checkout', branchName], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git checkout ${branchName} failed with exit code ${exitCode}`);
  }
}

export async function finalize(repoDir: string, env: WorkerEnv): Promise<void> {
  const prNumber = env.PR_NUMBER;
  if (!prNumber) {
    throw new Error('PR_NUMBER is required for the editor worker');
  }

  // Submit the PR review as a comment (Claude's output is already committed)
  const exitCode = spawn('gh', ['pr', 'review', prNumber, '--comment', '--body', 'Editorial review complete.'], {
    cwd: repoDir,
  });
  if (exitCode !== 0) {
    throw new Error(`gh pr review failed with exit code ${exitCode}`);
  }
}
