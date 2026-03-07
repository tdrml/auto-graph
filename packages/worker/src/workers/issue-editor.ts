import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

export async function prepare(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the issue-editor worker');
  }

  // Create the edit branch from main and push it
  let exitCode = spawn('git', ['checkout', '-b', branchName], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git checkout -b ${branchName} failed with exit code ${exitCode}`);
  }
  exitCode = spawn('git', ['push', '--set-upstream', 'origin', branchName], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git push --set-upstream origin ${branchName} failed with exit code ${exitCode}`);
  }
}

export async function finalize(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the issue-editor worker');
  }

  const issueNumber = env.ISSUE_NUMBER;
  const repoOwner = env.GITHUB_ORG;
  const repoName = env.REPO_NAME;

  const prTitle = `Edit: issue #${issueNumber ?? 'unknown'}`;
  const editIssueLabel = issueNumber ? `edit-issue:${issueNumber}` : '';
  const prBody = issueNumber
    ? `Closes #${issueNumber}\n\nAd hoc edit requested via issue.`
    : 'Ad hoc edit.';

  // Check if a PR already exists (Claude Code may have created one during the run)
  const checkCode = spawn(
    'gh',
    ['pr', 'view', branchName, '--repo', `${repoOwner}/${repoName}`, '--json', 'number'],
    { cwd: repoDir },
  );
  if (checkCode === 0) {
    return;
  }

  const args = [
    'pr', 'create',
    '--title', prTitle,
    '--body', prBody,
    '--head', branchName,
    '--base', 'main',
    '--repo', `${repoOwner}/${repoName}`,
  ];
  if (editIssueLabel) {
    args.push('--label', editIssueLabel);
  }

  const exitCode = spawn('gh', args, { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`gh pr create failed with exit code ${exitCode}`);
  }
}
