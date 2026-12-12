import assert from 'node:assert/strict';
import test from 'node:test';
import { formatLastPreListingGmp, formatOverallSubscription, hasListingStarted, isBeforeListing, formatPriceReturn, isListingCaptureWindow } from './ipo-prices.ts';

test('displays gains against the upper band with two decimal places', () => {
  assert.equal(formatPriceReturn(502, 422).text, '₹502.00 (+18.96%)');
  assert.equal(formatPriceReturn(191, 200).text, '₹191.00 (-4.50%)');
  assert.equal(formatPriceReturn(200, 200).text, '₹200.00 (0.00%)');
  assert.equal(formatPriceReturn(502).text, '₹502.00');
  assert.equal(formatPriceReturn(undefined, 422).text, '—');
});

test('listing quotes dispatch only on weekdays from 10:05 through 10:15 IST', () => {
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T10:04:59+05:30')), false);
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T10:05:00+05:30')), true);
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T10:15:59+05:30')), true);
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T10:16:00+05:30')), false);
  assert.equal(isListingCaptureWindow(new Date('2026-12-12T10:15:00+05:30')), false);
});

test('listed cards retain the frozen rumor and reported subscription, including zero', () => {
  const listed = { status: 'LISTED', priceBandMax: 200, lastPreListingRumor: 0,
    listing: { finalGmp: 19 }, gmp: { amount: 25, percentage: 12.5 },
    subscription: { total: 2.52 } } as Parameters<typeof formatLastPreListingGmp>[0];
  assert.equal(formatLastPreListingGmp(listed), '₹0 (0.0%)');
  assert.equal(formatLastPreListingGmp({ ...listed, lastPreListingRumor: 20 }), '₹20 (+10.0%)');
  assert.equal(formatOverallSubscription(listed), '2.52x');
  assert.equal(formatOverallSubscription({ ...listed, subscription: { total: 0 } }), '0x');
  assert.equal(formatLastPreListingGmp({ ...listed, lastPreListingRumor: undefined, gmp: undefined, listing: undefined }), '—');
});

test('the listing transition and rumor freeze both start at 10:00 IST', () => {
  assert.equal(hasListingStarted('2026-12-14', '2026-12-14', '09:59'), false);
  assert.equal(hasListingStarted('2026-12-14', '2026-12-14', '10:00'), true);
  assert.equal(isBeforeListing(new Date('2026-12-14T09:59:59+05:30'), '2026-12-14'), true);
  assert.equal(isBeforeListing(new Date('2026-12-14T10:00:00+05:30'), '2026-12-14'), false);
});
