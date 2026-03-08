import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

export async function prepare(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the writer worker');
  }

  // Create the chapter branch from main and push it.
  // If the branch already exists on the remote (from a prior failed attempt),
  // force-push to reset it to the current main.
  let exitCode = spawn('git', ['checkout', '-b', branchName], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git checkout -b ${branchName} failed with exit code ${exitCode}`);
  }
  exitCode = spawn('git', ['push', '--set-upstream', '--force-with-lease', 'origin', branchName], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git push --set-upstream origin ${branchName} failed with exit code ${exitCode}`);
  }
}

export async function finalize(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the writer worker');
  }

  const chapterNumber = env.CHAPTER_NUMBER ?? branchName.replace('chapter-', '');
  const projectId = env.PROJECT_ID;

  const prTitle = `Chapter ${chapterNumber}`;
  const prLabels = `project:${projectId},chapter:${chapterNumber}`;
  const issueNumber = env.ISSUE_NUMBER;
  const prBody = issueNumber ? `Closes #${issueNumber}\n\nAutomated chapter draft` : 'Automated chapter draft';

  // Check if a PR already exists (Claude Code may have created one during the run)
  const checkCode = spawn(
    'gh',
    ['pr', 'view', branchName, '--json', 'number'],
    { cwd: repoDir },
  );
  if (checkCode === 0) {
    // PR already exists — nothing to do
    return;
  }

  const exitCode = spawn(
    'gh',
    ['pr', 'create', '--title', prTitle, '--body', prBody, '--label', prLabels, '--head', branchName, '--base', 'main'],
    { cwd: repoDir },
  );
  if (exitCode !== 0) {
    throw new Error(`gh pr create failed with exit code ${exitCode}`);
  }
}
