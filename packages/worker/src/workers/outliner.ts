import type { WorkerEnv } from '../types.js';

export async function prepare(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Outliner works on main branch; no branch setup required
}

export async function finalize(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Claude commits outline files directly to main; no post-processing needed
}
