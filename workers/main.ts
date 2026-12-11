// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import openNextHandler from '../.open-next/worker.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
export * from '../.open-next/worker.js';

export * from './schedule';
import { determineScheduledMode, ScheduledEvent } from './schedule';

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface WorkerEnv {
  CRON_SECRET?: string;
  DATABASE_URL?: string;
  IPO_ALERTS_KEY?: string;
  IPO_GMP_247?: string;
  INDIAN_API_KEY?: string;
  INDIAN_API_BASE_URL?: string;
  IPOGMP247_API_URL?: string;
  IPO_GURU_KEY?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  PAN_ENCRYPTION_KEY?: string;
  [key: string]: unknown;
}

/**
 * Handle Cloudflare Scheduled (Cron) Events.
 *
 * IPO catalog refreshes daily; GMP, subscription, CMP, lifecycle, and company research
 * use their own scheduled modes.
 * Legacy and test cron events are mapped in schedule.ts.
 *
 * Dispatches an in-process request directly to the Next.js internal /api/ingest/trigger route,
 * preserving CRON_SECRET authentication and all provider fallback/retention logic
 * without requiring any external network HTTP calls.
 */
export async function handleScheduledEvent(
  event: ScheduledEvent,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const { mode, utcTimeFormatted } = determineScheduledMode(event);
  const cron = event.cron;

  console.log(`[Worker Scheduled] Received cron trigger "${cron}" scheduled for ${utcTimeFormatted}, mapped execution mode to: "${mode}"`);

  const cronSecret = env.CRON_SECRET || (typeof process !== 'undefined' ? process.env?.CRON_SECRET : '') || '';

  const internalUrl = 'http://localhost/api/ingest/trigger';
  const request = new Request(internalUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${cronSecret}`,
      'x-cron-source': 'cloudflare-worker-scheduled',
      'x-cron-trigger': cron,
    },
    body: JSON.stringify({
      mode,
      source: 'cloudflare-scheduled',
      scheduledCron: cron,
      scheduledTime: event.scheduledTime,
    }),
  });

  return (openNextHandler as { fetch: (req: Request, env: unknown, ctx: ExecutionContext) => Promise<Response> }).fetch(
    request,
    env,
    ctx
  );
}

async function fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
  return (openNextHandler as { fetch: (req: Request, env: unknown, ctx: ExecutionContext) => Promise<Response> }).fetch(
    request,
    env,
    ctx
  );
}

/** Cloudflare calls this export for every configured cron event. */
export async function scheduled(event: ScheduledEvent, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(
    handleScheduledEvent(event, env, ctx).then((response) => {
      if (!response.ok && response.status !== 204) {
        console.error(`[Worker Scheduled] ${event.cron} failed with HTTP ${response.status}`);
      }
    }).catch((err) => {
      console.error('[Worker Scheduled Error]:', err);
    })
  );
}

const workerHandler = { fetch, scheduled };

export default workerHandler;
