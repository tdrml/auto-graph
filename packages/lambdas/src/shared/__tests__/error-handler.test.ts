import { describe, it, expect, vi, beforeEach } from 'vitest';
import { withErrorHandling } from '../error-handler.js';
import { createLogger } from '@auto-graph/core';
import type { AgentRunService, ProjectService } from '@auto-graph/core';

beforeEach(() => {
  vi.restoreAllMocks();
});

function makeAgentRunService(): AgentRunService {
  return {
    updateStatus: vi.fn().mockResolvedValue(undefined),
  } as unknown as AgentRunService;
}

function makeProjectService(): ProjectService {
  return {
    updateStatus: vi.fn().mockResolvedValue(undefined),
  } as unknown as ProjectService;
}

describe('withErrorHandling', () => {
  it('returns the result when handler succeeds', async () => {
    const handler = vi.fn().mockResolvedValue('ok');
    const logger = createLogger('test');
    const wrapped = withErrorHandling(handler, { logger });

    const result = await wrapped('arg1');
    expect(result).toBe('ok');
    expect(handler).toHaveBeenCalledWith('arg1');
  });

  it('re-throws the original error', async () => {
    const boom = new Error('boom');
    const handler = vi.fn().mockRejectedValue(boom);
    const logger = createLogger('test');
    const wrapped = withErrorHandling(handler, { logger });

    await expect(wrapped()).rejects.toThrow('boom');
  });

  it('updates agentRun status to FAILED when runId provided', async () => {
    const agentRunService = makeAgentRunService();
    const logger = createLogger('test');

    const handler = vi.fn().mockRejectedValue(new Error('failure'));
    const wrapped = withErrorHandling(handler, {
      logger,
      runId: 'run-001',
      agentRunService,
    });

    await expect(wrapped()).rejects.toThrow('failure');

    expect(agentRunService.updateStatus).toHaveBeenCalledWith('run-001', 'FAILED', {
      completedAt: expect.any(String),
      errorMessage: 'failure',
    });
  });

  it('updates project status to FAILED when projectId provided', async () => {
    const projectService = makeProjectService();
    const logger = createLogger('test');

    const handler = vi.fn().mockRejectedValue(new Error('project failure'));
    const wrapped = withErrorHandling(handler, {
      logger,
      projectId: 'proj-001',
      projectService,
    });

    await expect(wrapped()).rejects.toThrow('project failure');

    expect(projectService.updateStatus).toHaveBeenCalledWith('proj-001', 'FAILED');
  });

  it('does not call services when not provided', async () => {
    const agentRunService = makeAgentRunService();
    const handler = vi.fn().mockRejectedValue(new Error('no services'));
    const logger = createLogger('test');
    const wrapped = withErrorHandling(handler, { logger });

    await expect(wrapped()).rejects.toThrow('no services');

    expect(agentRunService.updateStatus).not.toHaveBeenCalled();
  });

  it('re-throws original error even when agentRunService.updateStatus fails', async () => {
    const agentRunService = makeAgentRunService();
    (agentRunService.updateStatus as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('dynamo down'),
    );
    const logger = createLogger('test');

    const handler = vi.fn().mockRejectedValue(new Error('original'));
    const wrapped = withErrorHandling(handler, {
      logger,
      runId: 'run-002',
      agentRunService,
    });

    await expect(wrapped()).rejects.toThrow('original');
  });

  it('updates both agentRun and project when both provided', async () => {
    const agentRunService = makeAgentRunService();
    const projectService = makeProjectService();
    const logger = createLogger('test');

    const handler = vi.fn().mockRejectedValue(new Error('both fail'));
    const wrapped = withErrorHandling(handler, {
      logger,
      runId: 'run-003',
      projectId: 'proj-003',
      agentRunService,
      projectService,
    });

    await expect(wrapped()).rejects.toThrow('both fail');

    expect(agentRunService.updateStatus).toHaveBeenCalledOnce();
    expect(projectService.updateStatus).toHaveBeenCalledOnce();
  });
});
