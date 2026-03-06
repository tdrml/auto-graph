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

export async function finalize(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // No-op: Claude posts the PR review (--approve or --request-changes) during its run.
  // The reconcile handler reads the review state to determine next steps.
}
