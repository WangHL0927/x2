import type { Database } from '../db.ts';
import { events } from './events.ts';
import { log, sqlstate } from './logger.ts';

type WorkerName = 'review' | 'metrics' | 'index' | 'task';
const recentStartMs = 15 * 60 * 1000;
const finishIntervals = 3;
export const workerFailureLimit = 3;

function trackWorker(name: WorkerName, intervalMs: number, start = new Date()) {
  let last_started_at: Date | null = null;
  let last_finished_at: Date | null = null;
  let last_error: string | null = null;
  let consecutive_failures = 0;
  const startupGraceMs = finishIntervals * intervalMs;
  const finishGraceMs = Math.max(startupGraceMs, recentStartMs);
  return {
    started(at = new Date()) { last_started_at = at; },
    finished(error: string | null, at = new Date()) {
      last_finished_at = at;
      last_error = error;
      consecutive_failures = error === null ? 0 : consecutive_failures + 1;
    },
    skipped(reason: string, at = new Date()) {
      last_finished_at = at;
      last_error = reason;
      consecutive_failures = 0;
    },
    status(now: Date, readyTasks = true) {
      const starting = last_started_at === null && last_finished_at === null
        && now.getTime() - start.getTime() <= startupGraceMs;
      const recentStart = last_started_at !== null && (last_finished_at === null || last_started_at > last_finished_at)
        && now.getTime() - last_started_at.getTime() < recentStartMs;
      const recentFinish = last_finished_at !== null && now.getTime() - last_finished_at.getTime() <= finishGraceMs;
      const taskOnTime = !readyTasks || now.getTime() - (last_finished_at ?? start).getTime() <= finishGraceMs;
      const healthy = consecutive_failures < workerFailureLimit
        && (name === 'task' ? taskOnTime : starting || recentStart || recentFinish);
      return { name, last_started_at, last_finished_at, last_error, consecutive_failures, healthy };
    }
  };
}

const trackers = new Map<WorkerName, ReturnType<typeof trackWorker>>();
type RunResult = { error?: string; skipped?: string; nextDelayMs?: number };

function every(name: WorkerName, { intervalMs, enabled }: { intervalMs: number; enabled: boolean },
  run: (signal: AbortSignal) => Promise<RunResult>) {
  if (!enabled) return;
  const tracker = trackWorker(name, intervalMs);
  trackers.set(name, tracker);
  const controller = new AbortController();
  let timer: NodeJS.Timeout;
  let running: Promise<void> | undefined;

  async function round() {
    tracker.started();
    let result: RunResult;
    try {
      result = await run(controller.signal);
    } catch (error) {
      result = { error: name === 'metrics' ? 'metrics_job_failed' : `${name}_batch_error` };
      log.error('job_round_failed', { name, error: result.error, ...sqlstate(error) });
    }
    if (result.skipped) tracker.skipped(result.skipped);
    else tracker.finished(result.error ?? null);
    schedule(result.nextDelayMs ?? (name === 'metrics' ? intervalMs - Date.now() % intervalMs : intervalMs));
  }

  function schedule(delay: number) {
    if (controller.signal.aborted) return;
    timer = setTimeout(() => { running = round(); }, delay);
    timer.unref();
  }

  schedule(name === 'metrics' ? 0 : intervalMs);
  return async () => {
    controller.abort();
    clearTimeout(timer);
    await running;
    if (trackers.get(name) === tracker) trackers.delete(name);
  };
}

function record(db: Database, tenantId: string, name: string, outcome: 'succeeded' | 'failed' | 'cancelled',
  startedAt: Date, error?: string | null) {
  return events.write('job', {
    tenant_id: tenantId, type: 'job_finished', name,
    fields: { outcome, duration_ms: Math.max(0, Date.now() - startedAt.getTime()), ...(error && { error }) }
  }, db);
}

function health(readyTasks = true, now = new Date()) {
  return [...trackers.values()].map(tracker => tracker.status(now, readyTasks));
}

export const jobs = { every, record, health };
