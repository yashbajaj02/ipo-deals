import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIpoAlertsSubscription } from './subscription-normalizer.ts';
import { isSubscriptionOfferOpen } from './offer-window.ts';
import { resolveIpoMatch } from './ipo-matcher.ts';

test('IPO Alerts documented overall subscription fields normalize for Neon', () => {
  const result = normalizeIpoAlertsSubscription({
    slug: 'example-ipo',
    name: 'Example Limited',
    symbol: 'EXAMPLE',
    subscription: {
      noOfSharesOffered: 94_436_030,
      noOfsharesBid: 3_076_873_492,
      timesSubscribed: 32.58,
      updatedAt: '2026-12-11T08:03:00.000Z',
    },
  });

  assert.equal(result?.totalSubscription, 32.58);
  assert.equal(result?.sharesOffered, 94_436_030);
  assert.equal(result?.sharesBid, 3_076_873_492);
  assert.equal(result?.symbol, 'EXAMPLE');
});

test('IPO Alerts subscription derives total only from real shares or an explicit overall value', () => {
  const fromShares = normalizeIpoAlertsSubscription({
    slug: 'shares-ipo',
    subscription: { noOfSharesOffered: 100, noOfsharesBid: 250 },
  });
  assert.equal(fromShares?.totalSubscription, 2.5);

  const fromCategories = normalizeIpoAlertsSubscription({
    slug: 'categories-ipo',
    subscription: { categories: { qib: 1.2, nii: 0.8, retail: 3.1 } },
  });
  assert.equal(fromCategories, null);
});

test('IPO Alerts maps category aliases without inventing a total', () => {
  const result = normalizeIpoAlertsSubscription({
    slug: 'category-aliases',
    subscription: { overall_subscription: '1.02x', qib_subscription: '0.50x', nii_subscription: '1.20x', retail_subscription: '0.80x' },
  });
  assert.equal(result?.totalSubscription, 1.02);
  assert.equal(result?.qibSubscription, 0.5);
  assert.equal(result?.niiSubscription, 1.2);
  assert.equal(result?.retailSubscription, 0.8);
});

test('subscription rows carry a unique price/date fingerprint for legal-name mismatches', () => {
  const subscription = normalizeIpoAlertsSubscription({
    name: 'Consumer Brand',
    price_range: '₹142 - ₹152',
    open_date: '2026-12-07',
    close_date: '2026-12-09',
    board: 'Mainboard',
    subscription: { timesSubscribed: 1.4 },
  });
  assert.equal(subscription?.priceBandMax, 152);
  assert.equal(subscription?.offerStartDate, '2026-12-07');
  const match = resolveIpoMatch(subscription!, [{
    slug: 'gujvictory', companySlug: 'gujvictory', companyName: 'Gujarat Victory Forgings',
    category: 'MAINBOARD', priceBandMax: 152, offerStartDate: '2026-12-06',
    offerEndDate: '2026-12-08', lotSize: 98,
  }]);
  assert.equal(match.match?.slug, 'gujvictory');
});

test('IPO Alerts missing bid data stays unavailable instead of inventing a zero', () => {
  assert.equal(normalizeIpoAlertsSubscription({ slug: 'no-bids-ipo' }), null);
  assert.equal(normalizeIpoAlertsSubscription({ slug: 'no-bids-ipo', subscription: { timesSubscribed: '—' } }), null);
});

test('subscription ingestion includes a database-CLOSED IPO through its close date', () => {
  assert.equal(isSubscriptionOfferOpen('CLOSED', '2026-12-09', '2026-12-11', '2026-12-11'), true);
  assert.equal(isSubscriptionOfferOpen('OPEN', '2026-12-09', '2026-12-11', '2026-12-11', '17:29'), true);
  assert.equal(isSubscriptionOfferOpen('OPEN', '2026-12-09', '2026-12-11', '2026-12-11', '17:30'), false);
  assert.equal(isSubscriptionOfferOpen('CLOSED', '2026-12-09', '2026-12-11', '2026-12-11', '18:00'), false);
  assert.equal(isSubscriptionOfferOpen('CLOSED', '2026-12-09', '2026-12-11', '2026-12-12'), false);
  assert.equal(isSubscriptionOfferOpen('OPEN', '2026-12-12', '2026-12-13', '2026-12-11'), false);
});

test('subscription offer timestamps stored at IST midnight keep their IST calendar day', () => {
  const start = '2026-12-08T18:30:00.000Z';
  const end = new Date('2026-12-10T18:30:00.000Z');
  assert.equal(isSubscriptionOfferOpen('CLOSED', start, end, '2026-12-11'), true);
  assert.equal(isSubscriptionOfferOpen('CLOSED', start, end, '2026-12-12'), false);
});
