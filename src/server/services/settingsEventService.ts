import { db, schema } from '../db/index.js';
import { formatUtcSqlDateTime } from './localTimeService.js';

export async function appendSettingsEvent(input: {
  type: 'status' | 'token';
  title: string;
  message: string;
  level?: 'info' | 'warning' | 'error';
}) {
  try {
    await db.insert(schema.events).values({
      type: input.type,
      title: input.title,
      message: input.message,
      level: input.level ?? 'info',
      relatedType: 'settings',
      createdAt: formatUtcSqlDateTime(new Date()),
    }).run();
  } catch {
    // 事件记录失败不影响已提交的设置或维护操作。
  }
}
