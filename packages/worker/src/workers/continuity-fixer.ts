import type { WorkerEnv } from '../types.js';

export async function prepare(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Fixer works on main branch; no branch setup required
}

export async function finalize(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // The fixer commits and pushes its edits directly — no post-processing needed
}
