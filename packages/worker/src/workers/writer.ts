import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

export async function prepare(repoDir: string, env: WorkerEnv): Promise<void> {
  const branchName = env.BRANCH_NAME;
  if (!branchName) {
    throw new Error('BRANCH_NAME is required for the writer worker');
  }

  // Create the chapter branch from main and push it
  spawn('git', ['checkout', '-b', branchName], { cwd: repoDir });
  spawn('git', ['push', '--set-upstream', 'origin', branchName], { cwd: repoDir });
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

  spawn(
    'gh',
    ['pr', 'create', '--title', prTitle, '--body', 'Automated chapter draft', '--label', prLabels, '--head', branchName, '--base', 'main'],
    { cwd: repoDir },
  );
}
