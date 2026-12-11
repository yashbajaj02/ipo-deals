export interface ScheduledEvent {
  cron: string;
  type: string;
  scheduledTime: number;
}

export type ScheduledMode = 'full' | 'static' | 'dynamic' | 'cleanup' | 'research' | 'gmp' | 'subscription' | 'cmp' | 'listing' | 'lifecycle' | 'noop';

export interface ScheduledEvaluation {
  mode: ScheduledMode;
  utcHours: number;
  utcMinutes: number;
  utcTimeFormatted: string;
}

/**
 * Maps a Cloudflare Scheduled Event to an ingestion mode.
 *
 * Explicit cron schedules map to catalog, research, rumor, subscription, CMP,
 * lifecycle, or cleanup modes. Unknown schedules retain the dynamic fallback.
 */
export function determineScheduledMode(event: ScheduledEvent): ScheduledEvaluation {
  const cron = event.cron;
  const timeNum =
    typeof event.scheduledTime === 'number' && !isNaN(event.scheduledTime)
      ? event.scheduledTime < 1e11
        ? event.scheduledTime * 1000
        : event.scheduledTime
      : Date.now();
  const scheduledDate = new Date(timeNum);
  const utcHours = scheduledDate.getUTCHours();
  const utcMinutes = scheduledDate.getUTCMinutes();

  let mode: ScheduledMode = 'dynamic';

  if (cron === 'test' || cron === 'cleanup') {
    mode = 'cleanup';
  } else if (cron === '5,15,25,35,45,55 1-13 * * *') {
    // Cloudflare cron fields are UTC. 01:05 UTC (06:35 IST) is the spare
    // slot; the research run starts at 01:15 UTC (06:45 IST), then every 10m.
    mode = utcHours === 1 && utcMinutes === 5 ? 'noop' : 'research';
  } else if (
    cron === '15,25,35,45,55 1-13 * * *' ||
    cron === '15,25,35,45,55 1 * * *' ||
    cron === '5,15,25,35,45,55 2-13 * * *' ||
    cron === '15 1 * * *'
  ) {
    mode = 'research';
  } else if (cron === '30 0,2,4,6,8,10,12,14,16,18 * * *') {
    mode = 'gmp';
  } else if (cron === '30 4,6,8,10,12 * * *') {
    mode = 'subscription';
  } else if (cron === '0,35 12,18 * * *') {
    // UTC 12:00 is 17:30 IST (same-day offer close); UTC 18:35 is 00:05 IST
    // for daily cleanup. The cross-product's other two slots are no-ops.
    mode = (utcHours === 12 && utcMinutes === 0) || (utcHours === 18 && utcMinutes === 35)
      ? 'lifecycle'
      : 'noop';
  } else if (cron === '0,5,30,45 4,6,8,10,12 * * 1-5') {
    // CMP uses the 15:35 IST slot (10:05 UTC); the old 15:30 slot is retired.
    // Minute 5 at the other hours is an intentional no-op. Subscription at
    // 18:00 IST and the listing-day check remain in this shared quota-safe cron.
    if (utcMinutes === 30) mode = 'subscription';
    else if (utcMinutes === 45 && utcHours === 4) mode = 'listing';
    else if ((utcMinutes === 0 && [4, 6, 8].includes(utcHours)) || (utcMinutes === 5 && utcHours === 10)) mode = 'cmp';
    else mode = 'noop';
  } else if (cron === '0,30,45 4,6,8,10,12 * * 1-5') {
    // Combine subscription, CMP and listing work in one Worker cron expression.
    // Unused minute/hour combinations are explicit no-ops and make no API calls.
    if (utcMinutes === 30) mode = 'subscription';
    else if (utcMinutes === 45 && utcHours === 4) mode = 'listing';
    else if (utcMinutes === 0 && [4, 6, 8, 10].includes(utcHours)) mode = 'cmp';
    else mode = 'noop';
  } else if (cron === '0 4,6,8,10 * * 1-5') {
    mode = 'cmp';
  } else if (cron === '45 4 * * 1-5') {
    mode = 'listing';
  } else if (cron === '35 18 * * *') {
    mode = 'lifecycle';
  } else if (
    cron === '0 2 * * *' ||
    cron === '0 14 * * *' ||
    cron === '0 2,14 * * *' ||
    cron === 'full' ||
    cron === 'static'
  ) {
    mode = 'full';
  } else if (cron === '0 1 * * *') {
    mode = 'static';
  } else {
    // Total minutes since UTC midnight: [0, 1439]
    const totalMinutes = utcHours * 60 + utcMinutes;

    // 02:00 UTC window (target: 120m). Tolerates drift from 01:55 to 02:20 UTC (115m - 140m).
    // The next scheduled run is at 02:30 UTC (150m), which is dynamic.
    const is0200Window = totalMinutes >= 115 && totalMinutes <= 140;

    // 14:00 UTC window (target: 840m). Tolerates drift from 13:55 to 14:20 UTC (835m - 860m).
    // The next scheduled run is at 14:30 UTC (870m), which is dynamic.
    const is1400Window = totalMinutes >= 835 && totalMinutes <= 860;

    if (is0200Window || is1400Window) {
      mode = 'full';
    } else {
      mode = 'dynamic';
    }
  }

  const utcTimeFormatted = `${String(utcHours).padStart(2, '0')}:${String(utcMinutes).padStart(2, '0')} UTC`;
  return {
    mode,
    utcHours,
    utcMinutes,
    utcTimeFormatted,
  };
}

