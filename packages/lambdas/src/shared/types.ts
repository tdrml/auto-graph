import type { Logger } from '@auto-graph/core';
import type { EnvironmentConfig } from '@auto-graph/core';

export interface HandlerContext {
  logger: Logger;
  correlationId: string;
  config: EnvironmentConfig;
}
