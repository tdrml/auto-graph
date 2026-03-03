/**
 * Module-level queue for the integration test pipeline runner.
 * Imported inside vi.mock factories to avoid circular dependency issues.
 */

export const pendingQueue: unknown[] = [];

export function addToQueue(item: unknown): void {
  pendingQueue.push(item);
}

export function resetQueue(): void {
  pendingQueue.length = 0;
}

export function getPendingItems(): unknown[] {
  return [...pendingQueue];
}

export function shiftNextItem(): unknown | undefined {
  return pendingQueue.shift();
}
