import type { WorkerEnv } from '../types.js';

export async function prepare(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Refiner works on main branch (default after clone). No branch switching needed.
  // Claude will read repo content and update the GitHub issue.
}

export async function finalize(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Claude handles everything: updating the issue body and adding the `edit` label.
  // No additional steps needed.
}
