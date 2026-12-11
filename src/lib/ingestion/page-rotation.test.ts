import assert from 'node:assert/strict';
import test from 'node:test';
import { getNextIpoAlertsPage } from './page-rotation.ts';

test('starts on the first provider page when there is no cursor', () => {
  assert.equal(getNextIpoAlertsPage(null, 6), 1);
});

test('rotates across provider pages even when local IPO count is smaller', () => {
  assert.equal(getNextIpoAlertsPage(5, 6), 6);
  assert.equal(getNextIpoAlertsPage(6, 6), 1);
});

test('honors an explicit page and wraps it to the provider page count', () => {
  assert.equal(getNextIpoAlertsPage(null, 6, 6), 6);
  assert.equal(getNextIpoAlertsPage(null, 6, 7), 1);
});
