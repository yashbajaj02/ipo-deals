import assert from 'node:assert/strict';
import test from 'node:test';
import { readIpoMatchSignals, resolveIpoMatch } from './ipo-matcher.ts';

const issuer = { slug: 'legal-name', companyName: 'Legal Company Ltd', priceBandMax: '152.00',
  offerStartDate: '2026-12-31', offerEndDate: '2027-01-04', category: 'MAINBOARD', lotSize: 100, issueSizeCrores: 500 };

test('matches a different brand by price, adjacent date across years and board', () => {
  const brand = { companyName: 'Consumer Brand', ...readIpoMatchSignals({
    priceRange: '₹140 – ₹152', startDate: '2027-01-01', category: 'Mainboard',
  }) };
  assert.equal(resolveIpoMatch(brand, [issuer]).match, issuer);
  assert.equal(resolveIpoMatch(brand, [{ ...issuer, priceBandMax: 151 }]).match, undefined);
  assert.equal(resolveIpoMatch({ ...brand, offerStartDate: '2027-01-02' }, [issuer]).match, undefined);
  assert.equal(resolveIpoMatch(brand, [issuer, { ...issuer, slug: 'unrelated' }]).ambiguous, true);
  assert.equal(resolveIpoMatch({ ...brand, priceBandMax: undefined }, [issuer]).match, undefined);
});

test('requires corroboration and honors conflicting identifiers', () => {
  const brand = { priceBandMax: 152, offerEndDate: '2027-01-05', lotSize: 102 };
  assert.equal(resolveIpoMatch(brand, [issuer]).match, issuer);
  assert.equal(resolveIpoMatch({ ...brand, lotSize: 103, issueSizeCrores: 510 }, [issuer]).match, issuer);
  assert.equal(resolveIpoMatch({ ...brand, lotSize: 103 }, [issuer]).match, undefined);
  assert.equal(resolveIpoMatch({ ...brand, isin: 'EXAMPLE-A' }, [{ ...issuer, isin: 'EXAMPLE-B' }]).ambiguous, true);
});
