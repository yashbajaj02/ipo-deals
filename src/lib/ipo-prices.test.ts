import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPriceReturn, isListingCaptureWindow } from './ipo-prices.ts';

test('displays gains against the upper band with two decimal places', () => {
  assert.equal(formatPriceReturn(502, 422).text, '₹502.00 (+18.96%)');
  assert.equal(formatPriceReturn(191, 200).text, '₹191.00 (-4.50%)');
  assert.equal(formatPriceReturn(200, 200).text, '₹200.00 (0.00%)');
  assert.equal(formatPriceReturn(502).text, '₹502.00');
  assert.equal(formatPriceReturn(undefined, 422).text, '—');
});

test('listing quotes dispatch only on weekdays during the IST opening window', () => {
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T09:29:59+05:30')), false);
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T09:30:00+05:30')), true);
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T09:35:59+05:30')), true);
  assert.equal(isListingCaptureWindow(new Date('2026-12-14T09:36:00+05:30')), false);
  assert.equal(isListingCaptureWindow(new Date('2026-12-12T09:30:00+05:30')), false);
});
