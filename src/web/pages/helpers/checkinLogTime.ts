export * from '../../domain/checkinLogTime.js';
import { parseServerUtcDateTime } from '../../domain/checkinLogTime.js';

// my-main 定开增量：紧凑「月/日 时:分:秒」展示（不含年份），供余额刷新链与签到日志使用。
// 其余格式化函数已统一收敛到 src/web/domain/checkinLogTime.ts。
export function formatMonthDayTimeLocal(
  value: string | null | undefined,
  locale = 'zh-CN',
  timeZone?: string,
): string {
  const date = parseServerUtcDateTime(value);
  if (!date) return String(value ?? '').trim() || '-';

  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}
