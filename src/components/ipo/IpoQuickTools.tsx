'use client';

import { useState } from 'react';
import { CalendarPlus, Share2 } from 'lucide-react';
import type { IpoItem } from '@/types/ipo';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });

function escapeCalendarText(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');
}

export function IpoQuickTools({ ipo }: { ipo: IpoItem }) {
  const [lots, setLots] = useState('1');
  const [shareMessage, setShareMessage] = useState('');
  const lotSize = ipo.lotSize ?? 0;
  const price = ipo.priceBandMax ?? ipo.issuePrice ?? 0;
  const quantity = Number(lots);
  const shares = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 100_000 ? quantity * lotSize : 0;
  const events = [
    ['Bidding opens', ipo.dates?.offerStartDate],
    ['Bidding closes', ipo.dates?.offerEndDate],
    ['Allotment date', ipo.dates?.allotmentDate],
    ['Listing date', ipo.dates?.listingDate],
  ].flatMap(([name, date]) => date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? [{ name: name!, date }] : []);

  function downloadCalendar() {
    const timestamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    const calendar = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//IPO Deals//IPO dates//EN',
      ...events.flatMap(({ name, date }, index) => [
        'BEGIN:VEVENT',
        `UID:${ipo.slug}-${index}@ipodeals`,
        `DTSTAMP:${timestamp}`,
        `DTSTART;VALUE=DATE:${date.replace(/-/g, '')}`,
        `SUMMARY:${escapeCalendarText(`${ipo.companyName} IPO · ${name}`)}`,
        'END:VEVENT',
      ]),
      'END:VCALENDAR', '',
    ].join('\r\n');
    const url = URL.createObjectURL(new Blob([calendar], { type: 'text/calendar;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${ipo.slug}.ics`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function shareIpo() {
    try {
      const url = new URL(`/ipos/${ipo.slug}`, window.location.origin).href;
      if (navigator.share) {
        await navigator.share({ title: `${ipo.companyName} IPO`, url });
      } else {
        await navigator.clipboard.writeText(url);
        setShareMessage('IPO link copied.');
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) setShareMessage('Could not share the IPO link.');
    }
  }

  return (
    <section className="ipo-card p-4 space-y-3">
      {lotSize > 0 && price > 0 && ipo.status !== 'LISTED' && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <label htmlFor="ipo-lots" className="text-sm font-bold block mb-1">Lot calculator</label>
            <div className="flex items-center gap-2">
              <input id="ipo-lots" value={lots} onChange={(event) => setLots(event.target.value)}
                type="number" min="1" max="100000" step="1" className="ipo-field w-24" />
              <span className="ipo-muted text-xs">lots</span>
            </div>
          </div>
          <div className="text-right" aria-live="polite">
            <span className="ipo-muted text-xs block">{shares > 0 ? `${shares.toLocaleString('en-IN')} shares at ${inr.format(price)}` : 'Enter a valid lot count'}</span>
            <strong className="font-numeric text-lg">{shares > 0 ? inr.format(shares * price) : '—'}</strong>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {events.length > 0 && <button type="button" onClick={downloadCalendar} className="ipo-field inline-flex items-center gap-1.5 cursor-pointer font-semibold text-sm">
          <CalendarPlus size={16} aria-hidden /> Add dates to calendar
        </button>}
        <button type="button" onClick={shareIpo} className="ipo-field inline-flex items-center gap-1.5 cursor-pointer font-semibold text-sm">
          <Share2 size={16} aria-hidden /> Share IPO
        </button>
      </div>
      {shareMessage && <p role="status" className="ipo-muted text-xs">{shareMessage}</p>}
    </section>
  );
}
