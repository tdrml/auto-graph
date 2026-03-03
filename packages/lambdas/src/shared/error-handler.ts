import type { Logger } from '@auto-graph/core';
import type { AgentRunService, ProjectService } from '@auto-graph/core';

export interface ErrorHandlerOptions {
  logger: Logger;
  runId?: string;
  projectId?: string;
  agentRunService?: AgentRunService;
  projectService?: ProjectService;
}

export function withErrorHandling<TArgs extends unknown[], TReturn>(
  handler: (...args: TArgs) => Promise<TReturn>,
  options: ErrorHandlerOptions,
): (...args: TArgs) => Promise<TReturn> {
  return async (...args: TArgs): Promise<TReturn> => {
    try {
      return await handler(...args);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      options.logger.error('Unhandled error in handler', {
        error,
        runId: options.runId,
        projectId: options.projectId,
      });

      const now = new Date().toISOString();

      const updates: Promise<void>[] = [];

      if (options.agentRunService !== undefined && options.runId !== undefined) {
        updates.push(
          options.agentRunService.updateStatus(options.runId, 'FAILED', {
            completedAt: now,
            errorMessage: error.message,
          }),
        );
      }

      if (options.projectService !== undefined && options.projectId !== undefined) {
        updates.push(options.projectService.updateStatus(options.projectId, 'FAILED'));
      }

      await Promise.allSettled(updates);

      throw err;
    }
  };
}
