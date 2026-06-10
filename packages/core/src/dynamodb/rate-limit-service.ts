import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AgentRunItem } from './types.js';

/**
 * Exit code used by the worker entrypoint when Claude CLI fails due to a
 * rate / usage limit. Distinct from the generic exit-code-1 so the reconcile
 * handler can differentiate.
 */
export const RATE_LIMIT_EXIT_CODE = 10;

const MAX_CONSECUTIVE_FAILURES = 7;

/** Buffer added to a CLI-reported reset time before retrying. */
const RESET_HINT_BUFFER_MS = 2 * 60_000;

export interface RateLimitBackoff {
  /** ISO-8601 timestamp — safe to retry after this time. */
  backoffUntil: string;
  /** Number of consecutive rate-limit failures (0 = healthy). */
  consecutiveFailures: number;
  /** ISO-8601 timestamp of the most recent failure. */
  lastFailureAt: string;
}

export interface TripResult {
  backoffUntil: string;
  consecutiveFailures: number;
  /** True when this call transitioned from 0 → 1 failures. */
  isFirstTrip: boolean;
  /** True when MAX_CONSECUTIVE_FAILURES has been exceeded. */
  exhausted: boolean;
}

/**
 * Manages the global rate-limit circuit breaker state.
 *
 * Stores a single record in the existing `{prefix}-projects` DynamoDB table
 * using a sentinel partition key (`__RATE_LIMIT__`) to avoid creating a new
 * table.
 */
export class RateLimitService {
  private readonly tableName: string;
  private readonly PK = '__RATE_LIMIT__';

  constructor(
    private readonly client: DynamoDBDocumentClient,
    prefix: string,
  ) {
    this.tableName = `${prefix}-projects`;
  }

  async getBackoff(): Promise<RateLimitBackoff | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { projectId: this.PK },
      }),
    );
    if (!result.Item) return undefined;
    return {
      backoffUntil: result.Item['backoffUntil'] as string,
      consecutiveFailures: result.Item['consecutiveFailures'] as number,
      lastFailureAt: result.Item['lastFailureAt'] as string,
    };
  }

  /** Returns true when the backoff window has not yet elapsed. */
  async isActive(): Promise<boolean> {
    const backoff = await this.getBackoff();
    if (!backoff) return false;
    return new Date(backoff.backoffUntil) > new Date();
  }

  /**
   * Increments the failure counter and computes the next backoff window.
   *
   * Uses a conditional write to handle concurrent workers tripping the
   * breaker simultaneously — only one succeeds; others re-read.
   *
   * Backoff schedule: 1 h × 2^(n-1), capped at 24 h. When the Claude CLI
   * reported its own reset time ("resets 12:40pm (UTC)"), pass it as
   * `resetAt` — the breaker then waits until that time plus a small buffer
   * instead of guessing exponentially. The hint is ignored when it is in
   * the past or more than 24 h out (clock skew / parse error guard).
   */
  async tripBreaker(now: string, resetAt?: string): Promise<TripResult> {
    const current = await this.getBackoff();
    const currentFailures = current?.consecutiveFailures ?? 0;
    const newFailures = currentFailures + 1;

    if (newFailures > MAX_CONSECUTIVE_FAILURES) {
      return {
        backoffUntil: current?.backoffUntil ?? now,
        consecutiveFailures: newFailures,
        isFirstTrip: false,
        exhausted: true,
      };
    }

    const backoffHours = Math.min(Math.pow(2, newFailures - 1), 24);
    let backoffUntil = new Date(Date.now() + backoffHours * 3_600_000).toISOString();

    if (resetAt) {
      const hintMs = Date.parse(resetAt);
      if (!Number.isNaN(hintMs)) {
        const hintedUntil = hintMs + RESET_HINT_BUFFER_MS;
        if (hintedUntil > Date.now() && hintedUntil <= Date.now() + 24 * 3_600_000) {
          backoffUntil = new Date(hintedUntil).toISOString();
        }
      }
    }

    try {
      if (current) {
        await this.client.send(
          new UpdateCommand({
            TableName: this.tableName,
            Key: { projectId: this.PK },
            UpdateExpression:
              'SET backoffUntil = :bu, consecutiveFailures = :cf, lastFailureAt = :lf',
            ConditionExpression: 'consecutiveFailures = :currentCf',
            ExpressionAttributeValues: {
              ':bu': backoffUntil,
              ':cf': newFailures,
              ':lf': now,
              ':currentCf': currentFailures,
            },
          }),
        );
      } else {
        await this.client.send(
          new PutCommand({
            TableName: this.tableName,
            Item: {
              projectId: this.PK,
              backoffUntil,
              consecutiveFailures: newFailures,
              lastFailureAt: now,
            },
            ConditionExpression: 'attribute_not_exists(projectId)',
          }),
        );
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'ConditionalCheckFailedException') {
        // Another worker beat us — re-read and return current state
        const updated = await this.getBackoff();
        return {
          backoffUntil: updated?.backoffUntil ?? backoffUntil,
          consecutiveFailures: updated?.consecutiveFailures ?? newFailures,
          isFirstTrip: false,
          exhausted: false,
        };
      }
      throw err;
    }

    return {
      backoffUntil,
      consecutiveFailures: newFailures,
      isFirstTrip: currentFailures === 0,
      exhausted: false,
    };
  }

  /** Resets the breaker after a successful run. */
  async resetBackoff(): Promise<void> {
    // Overwrite with zeroed state. Keep the record so future getBackoff()
    // returns a clean object rather than undefined.
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          projectId: this.PK,
          backoffUntil: new Date(0).toISOString(),
          consecutiveFailures: 0,
          lastFailureAt: '',
        },
      }),
    );
  }

  /**
   * Scans agent-runs table for runs stuck in RATE_LIMITED status.
   * Used by the recovery Lambda to find work that needs re-enqueueing.
   */
  async listRateLimitedRuns(
    agentRunsTableName: string,
  ): Promise<AgentRunItem[]> {
    const items: AgentRunItem[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;

    do {
      const result = await this.client.send(
        new ScanCommand({
          TableName: agentRunsTableName,
          FilterExpression: '#status = :status',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':status': 'RATE_LIMITED' },
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );
      items.push(...((result.Items ?? []) as AgentRunItem[]));
      exclusiveStartKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    return items;
  }
}
