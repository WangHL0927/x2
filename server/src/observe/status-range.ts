import { invalidField } from '../shared/index.ts';
import type { StatusInput } from './inputs.ts';

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
export const dayString = (date: Date) => date.toISOString().slice(0, 10);
export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * dayMs);

type Bucket = 'hour' | 'day';
export const bucketWidth = { hour: hourMs, day: dayMs };
export type Range = { from: Date; to: Date; bucket: Bucket };
export type Period = { t: string };

export function statusRange({ from, to }: StatusInput, now: Date): Range {
  const end = to === undefined ? now : new Date(to);
  const start = from !== undefined ? new Date(from) : addDays(end, -30);
  const span = end.getTime() - start.getTime();
  if (!(span > 0 && span <= 366 * dayMs)) {
    throw invalidField('from', 'Invalid time range', 'invalid_range');
  }
  return { from: start, to: end, bucket: span <= 48 * hourMs ? 'hour' : 'day' };
}

export function periods({ from, to, bucket }: Range): Period[] {
  const width = bucketWidth[bucket];
  const result: Period[] = [];
  for (let start = Math.floor(from.getTime() / width) * width; start < to.getTime(); start += width) {
    result.push({ t: new Date(start).toISOString() });
  }
  return result;
}

export function observed(period: Period, { from, to }: Range) {
  return from < to && Date.parse(period.t) < to.getTime();
}
