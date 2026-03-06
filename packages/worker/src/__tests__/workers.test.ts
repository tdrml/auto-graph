import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../exec.js', () => ({
  exec: vi.fn(),
  spawn: vi.fn().mockReturnValue(0),
}));

import { exec, spawn } from '../exec.js';
import type { WorkerEnv } from '../types.js';
import { prepare as outlinerPrepare, finalize as outlinerFinalize } from '../workers/outliner.js';
import { prepare as plannerPrepare, finalize as plannerFinalize } from '../workers/planner.js';
import { prepare as writerPrepare, finalize as writerFinalize } from '../workers/writer.js';
import { prepare as editorPrepare, finalize as editorFinalize } from '../workers/editor.js';
import { prepare as reviserPrepare, finalize as reviserFinalize } from '../workers/reviser.js';
import {
  prepare as continuityPrepare,
  finalize as continuityFinalize,
} from '../workers/continuity-checker.js';

const baseEnv: WorkerEnv = {
  SYSTEM_PROMPT: Buffer.from('test prompt').toString('base64'),
  REPO_NAME: 'my-novel',
  GITHUB_TOKEN: 'ghp_test',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  GITHUB_ORG: 'test-org',
  WORKER_TYPE: 'writer',
  PROJECT_ID: 'proj-001',
};

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Outliner worker
// ---------------------------------------------------------------------------

describe('outliner worker', () => {
  it('prepare does nothing', async () => {
    await outlinerPrepare('/tmp/repo', baseEnv);
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
  });

  it('finalize does nothing', async () => {
    await outlinerFinalize('/tmp/repo', baseEnv);
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Planner worker
// ---------------------------------------------------------------------------

describe('planner worker', () => {
  it('prepare does nothing', async () => {
    await plannerPrepare('/tmp/repo', baseEnv);
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
  });

  it('finalize does nothing', async () => {
    await plannerFinalize('/tmp/repo', baseEnv);
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Writer worker
// ---------------------------------------------------------------------------

describe('writer worker', () => {
  it('prepare creates the chapter branch and pushes it', async () => {
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-05', CHAPTER_NUMBER: '05' };
    await writerPrepare('/tmp/repo', env);

    expect(vi.mocked(spawn)).toHaveBeenCalledWith('git', ['checkout', '-b', 'chapter-05'], {
      cwd: '/tmp/repo',
    });
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'git',
      ['push', '--set-upstream', 'origin', 'chapter-05'],
      { cwd: '/tmp/repo' },
    );
  });

  it('prepare throws when BRANCH_NAME is missing', async () => {
    await expect(writerPrepare('/tmp/repo', baseEnv)).rejects.toThrow(
      'BRANCH_NAME is required for the writer worker',
    );
  });

  it('prepare throws when git checkout -b fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(1);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-05' };
    await expect(writerPrepare('/tmp/repo', env)).rejects.toThrow(
      'git checkout -b chapter-05 failed with exit code 1',
    );
  });

  it('prepare throws when git push --set-upstream fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(0).mockReturnValueOnce(128);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-05' };
    await expect(writerPrepare('/tmp/repo', env)).rejects.toThrow(
      'git push --set-upstream origin chapter-05 failed with exit code 128',
    );
  });

  it('finalize creates a PR with correct labels when none exists', async () => {
    // gh pr view returns 1 (no existing PR), then gh pr create returns 0
    vi.mocked(spawn).mockReturnValueOnce(1).mockReturnValueOnce(0);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-05', CHAPTER_NUMBER: '05' };
    await writerFinalize('/tmp/repo', env);

    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining(['pr', 'create', '--title', 'Chapter 05', '--label', 'project:proj-001,chapter:05', '--head', 'chapter-05', '--base', 'main']),
      expect.objectContaining({ cwd: '/tmp/repo' }),
    );
  });

  it('finalize skips PR creation when PR already exists', async () => {
    // gh pr view returns 0 (PR exists)
    vi.mocked(spawn).mockReturnValueOnce(0);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-05', CHAPTER_NUMBER: '05' };
    await writerFinalize('/tmp/repo', env);

    // Should only call gh pr view, not gh pr create
    expect(vi.mocked(spawn)).toHaveBeenCalledOnce();
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'gh',
      ['pr', 'view', 'chapter-05', '--json', 'number'],
      expect.objectContaining({ cwd: '/tmp/repo' }),
    );
  });

  it('finalize throws when BRANCH_NAME is missing', async () => {
    await expect(writerFinalize('/tmp/repo', baseEnv)).rejects.toThrow(
      'BRANCH_NAME is required for the writer worker',
    );
  });

  it('finalize throws when gh pr create fails', async () => {
    // gh pr view returns 1 (no existing PR), then gh pr create returns 1
    vi.mocked(spawn).mockReturnValueOnce(1).mockReturnValueOnce(1);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-05', CHAPTER_NUMBER: '05' };
    await expect(writerFinalize('/tmp/repo', env)).rejects.toThrow(
      'gh pr create failed with exit code 1',
    );
  });

  it('finalize derives chapter number from branch name when CHAPTER_NUMBER missing', async () => {
    // gh pr view returns 1 (no existing PR), then gh pr create returns 0
    vi.mocked(spawn).mockReturnValueOnce(1).mockReturnValueOnce(0);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-03' };
    await writerFinalize('/tmp/repo', env);

    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining(['--label', 'project:proj-001,chapter:03']),
      expect.objectContaining({ cwd: '/tmp/repo' }),
    );
  });
});

// ---------------------------------------------------------------------------
// Editor worker
// ---------------------------------------------------------------------------

describe('editor worker', () => {
  it('prepare fetches and checks out the chapter branch', async () => {
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-03', PR_NUMBER: '7' };
    await editorPrepare('/tmp/repo', env);

    expect(vi.mocked(spawn)).toHaveBeenCalledWith('git', ['fetch', 'origin', 'chapter-03'], {
      cwd: '/tmp/repo',
    });
    expect(vi.mocked(spawn)).toHaveBeenCalledWith('git', ['checkout', 'chapter-03'], {
      cwd: '/tmp/repo',
    });
  });

  it('prepare throws when BRANCH_NAME is missing', async () => {
    await expect(editorPrepare('/tmp/repo', baseEnv)).rejects.toThrow(
      'BRANCH_NAME is required for the editor worker',
    );
  });

  it('prepare throws when git fetch fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(1);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-03' };
    await expect(editorPrepare('/tmp/repo', env)).rejects.toThrow(
      'git fetch origin chapter-03 failed with exit code 1',
    );
  });

  it('prepare throws when git checkout fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(0).mockReturnValueOnce(1);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-03' };
    await expect(editorPrepare('/tmp/repo', env)).rejects.toThrow(
      'git checkout chapter-03 failed with exit code 1',
    );
  });

  it('finalize submits a PR review comment', async () => {
    const env = { ...baseEnv, PR_NUMBER: '7' };
    await editorFinalize('/tmp/repo', env);

    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'gh',
      ['pr', 'review', '7', '--comment', '--body', 'Editorial review complete.'],
      expect.objectContaining({ cwd: '/tmp/repo' }),
    );
  });

  it('finalize throws when PR_NUMBER is missing', async () => {
    await expect(editorFinalize('/tmp/repo', baseEnv)).rejects.toThrow(
      'PR_NUMBER is required for the editor worker',
    );
  });

  it('finalize throws when gh pr review fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(1);
    const env = { ...baseEnv, PR_NUMBER: '7' };
    await expect(editorFinalize('/tmp/repo', env)).rejects.toThrow(
      'gh pr review failed with exit code 1',
    );
  });
});

// ---------------------------------------------------------------------------
// Reviser worker
// ---------------------------------------------------------------------------

describe('reviser worker', () => {
  it('prepare fetches and checks out the chapter branch', async () => {
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-02', PR_NUMBER: '5' };
    await reviserPrepare('/tmp/repo', env);

    expect(vi.mocked(spawn)).toHaveBeenCalledWith('git', ['fetch', 'origin', 'chapter-02'], {
      cwd: '/tmp/repo',
    });
    expect(vi.mocked(spawn)).toHaveBeenCalledWith('git', ['checkout', 'chapter-02'], {
      cwd: '/tmp/repo',
    });
  });

  it('prepare throws when BRANCH_NAME is missing', async () => {
    await expect(reviserPrepare('/tmp/repo', baseEnv)).rejects.toThrow(
      'BRANCH_NAME is required for the reviser worker',
    );
  });

  it('prepare throws when git fetch fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(1);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-02' };
    await expect(reviserPrepare('/tmp/repo', env)).rejects.toThrow(
      'git fetch origin chapter-02 failed with exit code 1',
    );
  });

  it('prepare throws when git checkout fails', async () => {
    vi.mocked(spawn).mockReturnValueOnce(0).mockReturnValueOnce(1);
    const env = { ...baseEnv, BRANCH_NAME: 'chapter-02' };
    await expect(reviserPrepare('/tmp/repo', env)).rejects.toThrow(
      'git checkout chapter-02 failed with exit code 1',
    );
  });

  it('finalize does nothing', async () => {
    await reviserFinalize('/tmp/repo', baseEnv);
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Continuity-checker worker
// ---------------------------------------------------------------------------

describe('continuity-checker worker', () => {
  it('prepare does nothing', async () => {
    await continuityPrepare('/tmp/repo', baseEnv);
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
  });

  it('finalize does nothing', async () => {
    await continuityFinalize('/tmp/repo', baseEnv);
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
  });
});
