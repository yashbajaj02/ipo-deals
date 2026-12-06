import { Activity, ArrowUpRight } from 'lucide-react';
import type { IpoFeedStage, IpoItem } from '@/types/ipo';

export function MarketPulse({ ipos, onSelect }: { ipos: IpoItem[]; onSelect: (tab: IpoFeedStage) => void }) {
  const stats = [
    { tab: 'UPCOMING', label: 'Upcoming' },
    { tab: 'CURRENT', label: 'Open for bids' },
    { tab: 'CLOSED', label: 'Awaiting listing' },
    { tab: 'PAST', label: 'Listed 7 days' },
  ] as const;

  return (
    <section className="market-pulse" aria-label="IPO market overview">
      <div className="market-pulse-content">
        <div className="market-pulse-label"><Activity size={15} aria-hidden /> IPO market</div>
        <h1>IPO dashboard</h1>
      </div>
      <div className="market-pulse-stats">
        {stats.map(({ tab, label }) => (
          <button key={tab} type="button" onClick={() => onSelect(tab)}>
            <span><strong>{ipos.filter((ipo) => ipo.feedStage === tab).length}</strong><ArrowUpRight size={15} aria-hidden /></span>
            <span>{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
