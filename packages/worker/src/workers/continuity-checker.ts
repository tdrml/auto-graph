import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { mergeContinuityState } from '@auto-graph/core';
import type { ContinuityState } from '@auto-graph/core';
import type { WorkerEnv } from '../types.js';
import { spawn } from '../exec.js';

const EMPTY_STATE: ContinuityState = {
  characters: [],
  timeline: [],
  plotThreads: [],
  worldState: {},
};

export async function prepare(_repoDir: string, _env: WorkerEnv): Promise<void> {
  // Continuity-checker works on main branch; no branch setup required
}

export async function finalize(repoDir: string, _env: WorkerEnv): Promise<void> {
  const deltaPath = join(repoDir, 'notes/continuity-delta.json');
  const statePath = join(repoDir, 'notes/continuity-state.json');

  if (!existsSync(deltaPath)) {
    console.log('[cc-finalize] No continuity-delta.json found, skipping merge');
    return;
  }

  // Read the delta produced by Claude
  const deltaContent = readFileSync(deltaPath, 'utf-8');
  const delta = JSON.parse(deltaContent) as Partial<ContinuityState>;

  // Read the existing full state (may not exist for chapter 1)
  let existingState: ContinuityState = EMPTY_STATE;
  if (existsSync(statePath)) {
    existingState = JSON.parse(readFileSync(statePath, 'utf-8')) as ContinuityState;
  }

  // Deterministic merge — no AI involved
  const mergedState = mergeContinuityState(existingState, delta);

  // Write the updated full state
  writeFileSync(statePath, JSON.stringify(mergedState, null, 2) + '\n', 'utf-8');

  // Stage, commit, and push
  let exitCode = spawn('git', ['add', 'notes/continuity-state.json'], { cwd: repoDir });
  if (exitCode !== 0) {
    throw new Error(`git add continuity-state.json failed with exit code ${exitCode}`);
  }

  exitCode = spawn('git', ['commit', '--amend', '--no-edit'], { cwd: repoDir });
  if (exitCode !== 0) {
    // If amend fails (e.g. Claude didn't commit), create a new commit
    exitCode = spawn('git', ['commit', '-m', 'update continuity state'], { cwd: repoDir });
    if (exitCode !== 0) {
      throw new Error(`git commit failed with exit code ${exitCode}`);
    }
  }

  exitCode = spawn('git', ['push', '--force-with-lease'], { cwd: repoDir });
  if (exitCode !== 0) {
    // Fall back to regular push if force-with-lease fails
    exitCode = spawn('git', ['push'], { cwd: repoDir });
    if (exitCode !== 0) {
      throw new Error(`git push failed with exit code ${exitCode}`);
    }
  }

  console.log('[cc-finalize] Merged continuity delta into full state and pushed');
}
