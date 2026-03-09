import type { WorkerEnv } from '../types.js';

export async function prepare(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Auditor works on main branch; no branch setup required
}

export async function finalize(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // The auditor commits and pushes its report directly — no post-processing needed
}
