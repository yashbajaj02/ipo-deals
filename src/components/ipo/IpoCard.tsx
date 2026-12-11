'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Clock,
  ClipboardList,
  RotateCcw,
  BarChart2,
  Bookmark,
} from 'lucide-react';
import { formatPriceReturn, lastPreListingGmp } from '@/lib/ipo-prices';
import { IpoItem, IpoAction } from '@/types/ipo';
import { cn, formatCardDateRange, formatTimelineDate } from '@/lib/utils';

interface IpoCardProps {
  ipo: IpoItem;
  isListedView?: boolean;
  saved?: boolean;
  onToggleSave?: () => void;
}

export function IpoCard({ ipo, isListedView, saved, onToggleSave }: IpoCardProps) {
  const [isDatesExpanded, setIsDatesExpanded] = useState<boolean>(false);
  const [imageError, setImageError] = useState<boolean>(false);

  // Logo Initials Fallback
  const getLogoInitials = () => {
    if (ipo.logoText) return ipo.logoText.slice(0, 3).toUpperCase();
    const parts = ipo.companyName.split(' ');
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return ipo.companyName.slice(0, 2).toUpperCase();
  };

  const isListed = isListedView || ipo.status === 'LISTED';

  // Single Relevant Action / State Pill
  const action: IpoAction = ipo.action || 'MAY_APPLY';
  const getSingleActionBadge = () => {
    if (isListed) {
      return {
        label: 'LISTED',
        classes:
          'bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800/40',
      };
    }
    if (ipo.feedStage === 'CLOSED' || ipo.feedStage === 'PAST') {
      return {
        label: ipo.feedStage === 'PAST' ? 'LISTED' : 'Closed',
        classes: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700',
      };
    }
    switch (action) {
      case 'APPLY':
        return {
          label: 'APPLY',
          classes:
            'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/40',
        };
      case 'AVOID':
        return {
          label: 'AVOID',
          classes:
            'bg-rose-50 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300 border border-rose-200/80 dark:border-rose-800/40',
        };
      case 'MAY_APPLY':
      default:
        return {
          label: 'MAY APPLY',
          classes:
            'bg-amber-50 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/40',
        };
    }
  };

  const actionBadge = getSingleActionBadge();

  // Dates formatted e.g. "Wed, 23 - Fri, 25 Sep 2026"
  const formattedDates = formatCardDateRange(ipo.dates);

  // Price Range
  const formatPriceRange = () => {
    if (ipo.priceBandMin && ipo.priceBandMax) {
      if (ipo.priceBandMin === ipo.priceBandMax) return `₹${ipo.priceBandMin}`;
      return `₹${ipo.priceBandMin} - ₹${ipo.priceBandMax}`;
    }
    if (ipo.priceBandMax) return `₹${ipo.priceBandMax}`;
    if (ipo.priceBandMin) return `₹${ipo.priceBandMin}`;
    if (ipo.issuePrice) return `₹${ipo.issuePrice}`;
    return ipo.feedStage === 'UPCOMING' ? 'Currently not available' : '—';
  };

  // Current unofficial rumor quote
  const hasGmp = ipo.gmp != null && ipo.gmp.amount != null && !ipo.gmp.isStale;
  const hasStaleGmp = ipo.gmp != null && ipo.gmp.amount != null && ipo.gmp.isStale;
  const gmpAmount = hasGmp ? ipo.gmp!.amount : null;
  const gmpPercent = hasGmp && ipo.gmp!.percentage != null ? ipo.gmp!.percentage : null;
  const formatGmp = () => {
    if (hasStaleGmp) {
      const updated = ipo.gmp?.sourceTimestamp
        ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(new Date(ipo.gmp.sourceTimestamp))
        : 'older quote';
      return `Stale · ${updated}`;
    }
    if (gmpAmount == null) return '—';
    const sign = gmpPercent != null && gmpPercent > 0 ? '+' : '';
    const pctStr = gmpPercent != null ? ` (${sign}${gmpPercent.toFixed(1)}%)` : '';
    return `₹${gmpAmount}${pctStr}`;
  };

  // Final / last recorded pre-listing rumor quote
  const lastGmp = lastPreListingGmp(ipo);
  const formatLastGmp = () => {
    if (lastGmp.amount == null) return '—';
    const percentage = lastGmp.percentage;
    return `₹${lastGmp.amount}${percentage != null ? ` (${percentage > 0 ? '+' : ''}${percentage.toFixed(1)}%)` : ''}`;
  };

  // Overall Subscription: Strictly real subscription total, never invented
  const formatOverallSubscription = () => {
    if (ipo.subscription?.total != null && !isNaN(ipo.subscription.total) && ipo.subscription.total >= 0) {
      return `${ipo.subscription.total}x`;
    }
    if (ipo.status === 'UPCOMING') return 'Not open';
    if (ipo.status === 'OPEN') return 'Awaiting feed';
    return 'Not reported';
  };

  // Lot Size
  const formatLotSize = () => {
    if (ipo.lotSize && ipo.lotSize > 0) {
      return `${ipo.lotSize} Shares`;
    }
    return ipo.feedStage === 'UPCOMING' ? 'Currently not available' : '—';
  };

  // Listed rows may lack a separately persisted final issue price when the
  // listing feed was unavailable. The cap price is the safe, source-backed
  // fallback; never fabricate listing or CMP values.
  const issuePrice = ipo.listing?.issuePrice ?? ipo.issuePrice ??
    (ipo.status === 'LISTED' ? ipo.priceBandMax : undefined);
  const listingData = formatPriceReturn(ipo.listing?.listingPrice, issuePrice);
  const currentData = formatPriceReturn(ipo.marketQuote?.ltp, issuePrice);

  // Timeline events: Strictly Open, Close, Allotment, Refund, Listing
  const timelineEvents = [
    {
      id: 'open',
      label: 'Open Date',
      date: ipo.dates?.offerStartDate,
      icon: CircleDot,
      iconClass: 'text-emerald-500',
    },
    {
      id: 'close',
      label: 'Close Date',
      date: ipo.dates?.offerEndDate,
      icon: Clock,
      iconClass: 'text-rose-500',
    },
    {
      id: 'allotment',
      label: 'Allotment Date',
      date: ipo.dates?.allotmentDate,
      icon: ClipboardList,
      iconClass: 'text-indigo-500',
    },
    {
      id: 'refund',
      label: 'Refund Date',
      date: ipo.dates?.refundDate || ipo.dates?.unblockingDate,
      icon: RotateCcw,
      iconClass: 'text-blue-500',
    },
    {
      id: 'listing',
      label: 'Listing Date',
      date: ipo.dates?.listingDate,
      icon: BarChart2,
      iconClass: 'text-amber-500',
    },
  ];

  const hasAnyDate = timelineEvents.some((event) => Boolean(event.date));

  return (
    <div className="ipo-card flex h-full flex-col hover:shadow-md transition-shadow duration-200 overflow-hidden">
      {/* Top Section */}
      <div className="p-4 sm:p-5">
        {/* Row 1: Logo & Company Name/Dates on Left, Action Pill always on Top-Right */}
        <div className="flex items-start justify-between gap-2.5 sm:gap-3">
          {/* Left: Logo & Company Name */}
          <Link
            href={`/ipos/${ipo.slug}`}
            className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1 group"
          >
            {/* 1. Logo */}
            {ipo.logoUrl && !imageError ? (
              <img
                src={ipo.logoUrl}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl object-contain bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-1 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-teal-100 text-teal-900 dark:bg-teal-900 dark:text-teal-100 flex items-center justify-center font-bold text-xs tracking-wider shrink-0 shadow-2xs">
                {getLogoInitials()}
              </div>
            )}

            {/* Company details */}
            <div className="min-w-0 flex-1">
              <h3 className="font-extrabold text-[1.08rem] tracking-tight leading-tight group-hover:text-teal-700 dark:group-hover:text-teal-300">
                {ipo.companyName}
              </h3>
              <p className="ipo-muted text-xs font-semibold mt-1">
                {ipo.category === 'SME' ? 'SME' : 'Mainboard'}{ipo.symbol && ` · ${ipo.symbol}`}
              </p>
              {/* 3. Open–Close date stays under company name */}
              <span className="text-[11px] text-slate-400 dark:text-slate-400 font-normal block mt-0.5">
                {formattedDates}
              </span>
            </div>
          </Link>

          {/* Right: Action Pill & Dates Button stacked vertically */}
          <div className="shrink-0 flex flex-col items-stretch justify-start gap-2 pt-0.5 w-[96px] sm:w-[104px]">
            <span
              className={cn(
                'text-[10px] sm:text-[11px] font-bold px-1.5 py-1.5 sm:py-1.5 rounded-xl uppercase tracking-wider block text-center leading-none whitespace-nowrap shadow-2xs',
                actionBadge.classes
              )}
            >
              {actionBadge.label}
            </span>
            <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDatesExpanded((prev) => !prev);
              }}
              aria-expanded={isDatesExpanded}
              aria-label="Toggle IPO dates timeline"
              className={cn(
                'flex-1 min-h-8 inline-flex items-center justify-center gap-1 py-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-all border cursor-pointer select-none',
                isDatesExpanded
                  ? 'bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-950/60 dark:text-blue-400 dark:border-blue-800/60 shadow-xs'
                  : 'bg-blue-50/70 text-blue-600 border-blue-100 hover:bg-blue-50 hover:border-blue-200 dark:bg-blue-950/30 dark:text-blue-400 dark:border-blue-900/50'
              )}
            >
              <span>Dates</span>
              {isDatesExpanded ? (
                <ChevronUp className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              ) : (
                <ChevronDown className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              )}
            </button>
            {onToggleSave && (
              <button type="button" aria-pressed={saved} aria-label={`${saved ? 'Unsave' : 'Save'} ${ipo.companyName}`}
                onClick={onToggleSave} className={cn('grid size-8 shrink-0 place-items-center rounded-xl border border-[var(--ipo-line)] cursor-pointer', saved && 'bg-[var(--ipo-selected)] text-[var(--ipo-accent)]')}>
                <Bookmark size={17} fill={saved ? 'currentColor' : 'none'} aria-hidden />
              </button>
            )}
            </div>
          </div>
        </div>

        {/* Expandable IPO Dates Section */}
        {isDatesExpanded && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-white/[0.06] rounded-xl bg-slate-50/75 dark:bg-[#111827]/80 p-3 sm:p-3.5">
            <div className="flex items-center gap-2 mb-2.5">
              <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h4 className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white">
                IPO Dates
              </h4>
            </div>

            {hasAnyDate ? (
              <div className="divide-y divide-slate-200/60 dark:divide-white/[0.04]">
                {timelineEvents.map((evt) => {
                  const Icon = evt.icon;
                  return (
                    <div
                      key={evt.id}
                      className="py-2 first:pt-0.5 last:pb-0.5 flex items-center justify-between text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0 pr-2">
                        <Icon className={cn('w-3.5 h-3.5 shrink-0', evt.iconClass)} />
                        <span className="text-slate-600 dark:text-slate-300 font-medium truncate">
                          {evt.label}
                        </span>
                      </div>
                      <span className="font-semibold text-slate-900 dark:text-white font-numeric shrink-0 whitespace-nowrap text-right">
                        {formatTimelineDate(evt.date)}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-1">
                Detailed timeline dates have not yet been announced.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Card Metrics: 2-column grid on all breakpoints */}
      <div className="ipo-metrics flex-1 content-start px-4 sm:px-5 py-3.5 text-left grid grid-cols-2 gap-2.5 sm:gap-x-4 sm:gap-y-2.5">
        {isListed ? (
          <>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Issue Price
              </span>
              <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-numeric block mt-0.5 break-words">
                {formatPriceReturn(issuePrice).text}
              </strong>
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Listing Price
              </span>
              <strong
                className={cn(
                  'text-sm font-semibold font-numeric block mt-0.5 break-words',
                  listingData.tone
                )}
              >
                {listingData.text}
              </strong>
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Current Price
              </span>
              <strong
                className={cn(
                  'text-sm font-semibold font-numeric block mt-0.5 break-words',
                  currentData.tone
                )}
              >
                {currentData.text}
              </strong>
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Lot Size
              </span>
              <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-numeric block mt-0.5 break-words">
                {formatLotSize()}
              </strong>
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Last pre-listing rumor
              </span>
              <strong
                className={cn(
                  'text-sm font-semibold font-numeric block mt-0.5 break-words',
                  (lastGmp.amount ?? 0) > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : (lastGmp.amount ?? 0) < 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-700 dark:text-slate-300'
                )}
              >
                {formatLastGmp()}
              </strong>
            </div>
            <div className="min-w-0">
              <span
                className="text-[11px] font-semibold ipo-muted block truncate"
                title="Overall Subscription"
              >
                Overall Sub.
              </span>
              <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-numeric block mt-0.5 break-words">
                {formatOverallSubscription()}
              </strong>
            </div>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Price Range
              </span>
              <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-numeric block mt-0.5 truncate">
                {formatPriceRange()}
              </strong>
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                {ipo.feedStage === 'PAST' ? 'Latest pre-listing rumor' : 'Rumors'}
              </span>
              <strong
                className={cn(
                  'text-sm font-semibold font-numeric block mt-0.5 truncate',
                  hasStaleGmp
                    ? 'text-slate-500 dark:text-slate-400'
                    : gmpPercent != null && gmpPercent > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : gmpPercent != null && gmpPercent < 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-700 dark:text-slate-300'
                )}
              >
                {formatGmp()}
              </strong>
            </div>
            <div className="min-w-0">
              <span
                className="text-[11px] font-semibold ipo-muted block truncate"
                title="Overall Subscription"
              >
                Overall Sub.
              </span>
              <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-numeric block mt-0.5 truncate">
                {formatOverallSubscription()}
              </strong>
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-semibold ipo-muted block truncate">
                Lot Size
              </span>
              <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-numeric block mt-0.5 truncate">
                {formatLotSize()}
              </strong>
            </div>
          </>
        )}
        {!isListed && ipo.feedStage === 'PAST' && (
          <>
            {['Listing Price', 'Current Price'].map((label) => (
              <div key={label}>
                <span className="ipo-muted block text-[11px] font-semibold">{label}</span>
                <strong className="text-xs">Awaiting listing</strong>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
