import { berlinToday } from '../../../shared/time/calendar-defaults';

export function isOverdue(
  task: { status: 'OPEN' | 'DONE'; dueDate: string },
  today: string = berlinToday(),
): boolean {
  return task.status === 'OPEN' && task.dueDate < today;
}
