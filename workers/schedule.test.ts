import test from 'node:test';
import assert from 'node:assert/strict';
import { determineScheduledMode, type ScheduledEvent } from './schedule.ts';

test('Scheduler: exact 02:00 UTC triggers full mode', () => {
  const event: ScheduledEvent = {
    cron: '*/30 * * * *',
    type: 'cron',
    scheduledTime: new Date('2026-10-01T02:00:00.000Z').getTime(),
  };

  const result = determineScheduledMode(event);
  assert.strictEqual(result.mode, 'full');
  assert.strictEqual(result.utcHours, 2);
  assert.strictEqual(result.utcMinutes, 0);
  assert.strictEqual(result.utcTimeFormatted, '02:00 UTC');
});

test('Scheduler: exact 14:00 UTC triggers full mode', () => {
  const event: ScheduledEvent = {
    cron: '*/30 * * * *',
    type: 'cron',
    scheduledTime: new Date('2026-10-01T14:00:00.000Z').getTime(),
  };

  const result = determineScheduledMode(event);
  assert.strictEqual(result.mode, 'full');
  assert.strictEqual(result.utcHours, 14);
  assert.strictEqual(result.utcMinutes, 0);
  assert.strictEqual(result.utcTimeFormatted, '14:00 UTC');
});

test('Scheduler: small execution-time drift around 02:00 UTC window triggers full mode', () => {
  const driftTestTimes = [
    '2026-10-01T01:58:00.000Z', // 2 minutes early
    '2026-10-01T01:59:30.000Z', // 30 seconds early
    '2026-10-01T02:00:30.000Z', // 30 seconds late
    '2026-10-01T02:01:15.000Z', // 75 seconds late
    '2026-10-01T02:05:00.000Z', // 5 minutes late
    '2026-10-01T02:10:00.000Z', // 10 minutes late
    '2026-10-01T02:15:00.000Z', // 15 minutes late
    '2026-10-01T02:20:00.000Z', // 20 minutes late (window upper bound)
  ];

  for (const timeStr of driftTestTimes) {
    const event: ScheduledEvent = {
      cron: '*/30 * * * *',
      type: 'cron',
      scheduledTime: new Date(timeStr).getTime(),
    };
    const result = determineScheduledMode(event);
    assert.strictEqual(result.mode, 'full', `Expected 'full' for timestamp ${timeStr}`);
  }
});

test('Scheduler: small execution-time drift around 14:00 UTC window triggers full mode', () => {
  const driftTestTimes = [
    '2026-10-01T13:58:00.000Z', // 2 minutes early
    '2026-10-01T13:59:45.000Z', // 15 seconds early
    '2026-10-01T14:00:45.000Z', // 45 seconds late
    '2026-10-01T14:01:15.000Z', // 75 seconds late (observed in logs)
    '2026-10-01T14:05:00.000Z', // 5 minutes late
    '2026-10-01T14:10:00.000Z', // 10 minutes late
    '2026-10-01T14:15:00.000Z', // 15 minutes late
    '2026-10-01T14:20:00.000Z', // 20 minutes late (window upper bound)
  ];

  for (const timeStr of driftTestTimes) {
    const event: ScheduledEvent = {
      cron: '*/30 * * * *',
      type: 'cron',
      scheduledTime: new Date(timeStr).getTime(),
    };
    const result = determineScheduledMode(event);
    assert.strictEqual(result.mode, 'full', `Expected 'full' for timestamp ${timeStr}`);
  }
});

test('Scheduler: normal 30-minute dynamic executions preserve dynamic mode', () => {
  const dynamicTimes = [
    '2026-10-01T00:00:00.000Z',
    '2026-10-01T00:30:00.000Z',
    '2026-10-01T01:00:00.000Z',
    '2026-10-01T01:30:00.000Z',
    '2026-10-01T02:30:00.000Z', // Next 30-min run after 02:00 full sync must be dynamic
    '2026-10-01T03:00:00.000Z',
    '2026-10-01T08:00:00.000Z',
    '2026-10-01T13:30:00.000Z',
    '2026-10-01T14:30:00.000Z', // Next 30-min run after 14:00 full sync must be dynamic
    '2026-10-01T15:00:00.000Z',
    '2026-10-01T23:30:00.000Z',
  ];

  for (const timeStr of dynamicTimes) {
    const event: ScheduledEvent = {
      cron: '*/30 * * * *',
      type: 'cron',
      scheduledTime: new Date(timeStr).getTime(),
    };
    const result = determineScheduledMode(event);
    assert.strictEqual(result.mode, 'dynamic', `Expected 'dynamic' for timestamp ${timeStr}`);
  }
});

test('Scheduler: legacy and test cron overrides are preserved', () => {
  assert.strictEqual(
    determineScheduledMode({ cron: 'test', type: 'cron', scheduledTime: Date.now() }).mode,
    'cleanup'
  );
  assert.strictEqual(
    determineScheduledMode({ cron: 'cleanup', type: 'cron', scheduledTime: Date.now() }).mode,
    'cleanup'
  );
  assert.strictEqual(
    determineScheduledMode({ cron: '0 2 * * *', type: 'cron', scheduledTime: Date.now() }).mode,
    'full'
  );
  assert.strictEqual(
    determineScheduledMode({ cron: '0 14 * * *', type: 'cron', scheduledTime: Date.now() }).mode,
    'full'
  );
});

test('Scheduler: configured three-hour cron stays dynamic to preserve provider quotas', () => {
  for (let hour = 0; hour < 24; hour += 3) {
    const result = determineScheduledMode({
      cron: '0 */3 * * *',
      type: 'cron',
      scheduledTime: Date.UTC(2026, 11, 6, hour),
    });
    assert.equal(result.mode, 'dynamic');
  }
});

test('Scheduler: rumor refresh cron maps to gmp mode', () => {
  assert.equal(determineScheduledMode({ cron: '30 0,2,4,6,8,10,12,14,16,18 * * *', type: 'cron', scheduledTime: Date.now() }).mode, 'gmp');
});

test('Scheduler: subscription refresh cron maps to subscription mode', () => {
  assert.equal(determineScheduledMode({ cron: '30 4,6,8,10,12 * * *', type: 'cron', scheduledTime: Date.now() }).mode, 'subscription');
});

test('Scheduler: weekday post-market cron maps to cmp mode', () => {
  assert.equal(determineScheduledMode({ cron: '0 4,6,8,10 * * 1-5', type: 'cron', scheduledTime: Date.now() }).mode, 'cmp');
});

test('Scheduler: the daily company research cron does not trigger a market sync', () => {
  const result = determineScheduledMode({
    cron: '15 1 * * *',
    type: 'cron',
    scheduledTime: Date.UTC(2026, 11, 6, 1),
  });
  assert.equal(result.mode, 'research');
});

test('Scheduler: paced research continuation cron maps to research mode', () => {
  const researchCrons = [
    { cron: '15,25,35,45,55 1 * * *', time: Date.UTC(2026, 11, 10, 1, 15) },
    { cron: '5,15,25,35,45,55 2-13 * * *', time: Date.UTC(2026, 11, 10, 2, 5) },
    { cron: '5,15,25,35,45,55 2-13 * * *', time: Date.UTC(2026, 11, 10, 13, 55) },
  ];
  for (const { cron, time } of researchCrons) {
    assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: time }).mode, 'research');
  }
});

test('Scheduler: consolidated research cron runs from the first IST slot', () => {
  const cron = '5,15,25,35,45,55 1-13 * * *';
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 1, 5) }).mode, 'research');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 1, 15) }).mode, 'research');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 1, 25) }).mode, 'research');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 13, 45) }).mode, 'research');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 13, 55) }).mode, 'research');
});

test('Scheduler: consolidated weekday market cron routes subscription, CMP, listing and no-op slots', () => {
  const cron = '0,5,30,45 4,6,8,10,12 * * 1-5';
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 4, 30) }).mode, 'subscription');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 4, 0) }).mode, 'cmp');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 4, 45) }).mode, 'listing');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 8, 0) }).mode, 'cmp');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 10, 5) }).mode, 'cmp');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 10, 0) }).mode, 'noop');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 12, 30) }).mode, 'subscription');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 12, 5) }).mode, 'noop');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 10, 10, 45) }).mode, 'noop');
});

test('Scheduler: lifecycle runs after same-day close and at the overnight cleanup slot', () => {
  const cron = '0,35 12,18 * * *';
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 11, 12, 0) }).mode, 'lifecycle');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 11, 18, 35) }).mode, 'lifecycle');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 11, 12, 35) }).mode, 'noop');
  assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 11, 18, 0) }).mode, 'noop');
});

test('Scheduler: 10:35 and 10:45 IST research slots both map correctly', () => {
  const cron = '5,15,25,35,45,55 1-13 * * *';
  assert.equal(
    determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 11, 5, 5) }).mode,
    'research',
  );
  assert.equal(
    determineScheduledMode({ cron, type: 'cron', scheduledTime: Date.UTC(2026, 11, 11, 5, 15) }).mode,
    'research',
  );
});

test('Scheduler: each configured production cron maps to its intended mode', () => {
  const cases: Array<{ cron: string; time: number; mode: string }> = [
    { cron: '0 1 * * *', time: Date.UTC(2026, 11, 11, 1, 0), mode: 'static' },
    { cron: '5,15,25,35,45,55 1-13 * * *', time: Date.UTC(2026, 11, 11, 1, 5), mode: 'research' },
    { cron: '5,15,25,35,45,55 1-13 * * *', time: Date.UTC(2026, 11, 11, 1, 15), mode: 'research' },
    { cron: '30 0,2,4,6,8,10,12,14,16,18 * * *', time: Date.UTC(2026, 11, 11, 0, 30), mode: 'gmp' },
    { cron: '0,35 12,18 * * *', time: Date.UTC(2026, 11, 11, 12, 0), mode: 'lifecycle' },
    { cron: '0,35 12,18 * * *', time: Date.UTC(2026, 11, 11, 18, 35), mode: 'lifecycle' },
    { cron: '0,5,30,45 4,6,8,10,12 * * 1-5', time: Date.UTC(2026, 11, 11, 4, 30), mode: 'subscription' },
    { cron: '0,5,30,45 4,6,8,10,12 * * 1-5', time: Date.UTC(2026, 11, 11, 4, 0), mode: 'cmp' },
    { cron: '0,5,30,45 4,6,8,10,12 * * 1-5', time: Date.UTC(2026, 11, 11, 4, 45), mode: 'listing' },
    { cron: '0,5,30,45 4,6,8,10,12 * * 1-5', time: Date.UTC(2026, 11, 11, 10, 5), mode: 'cmp' },
    { cron: '0,5,30,45 4,6,8,10,12 * * 1-5', time: Date.UTC(2026, 11, 11, 6, 0), mode: 'cmp' },
  ];

  for (const { cron, time, mode } of cases) {
    assert.equal(determineScheduledMode({ cron, type: 'cron', scheduledTime: time }).mode, mode, `${cron} at ${new Date(time).toISOString()}`);
  }
});
