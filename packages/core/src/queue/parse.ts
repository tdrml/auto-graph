import { WorkItemSchema } from './schemas.js';
import type { WorkItem } from './types.js';

export function parseWorkItem(body: string): WorkItem {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`Failed to parse work item: body is not valid JSON`);
  }

  const result = WorkItemSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid work item: ${issues}`);
  }

  return result.data;
}
