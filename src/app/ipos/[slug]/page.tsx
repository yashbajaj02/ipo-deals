'use client';

/**
 * ==============================================================================
 * IPO DETAIL VIEW
 * ==============================================================================
 * Tabs: Overview | GMP | Subscription | Dates | Listing
 * Real Data Only • Clean Mobile-First UI • Theme Aware
 * ==============================================================================
 */

import React, { use, useState, useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { IpoItem } from '@/types/ipo';
import { formatPriceReturn, formatLastPreListingGmp, formatOverallSubscription } from '@/lib/ipo-prices';
import type { IssueResearchField } from '@/lib/data/research-summary';
import { SubscriptionGauge } from '@/components/ui/SubscriptionGauge';
import { IpoQuickTools } from '@/components/ipo/IpoQuickTools';
import { useIpoWatchlist } from '@/lib/use-ipo-watchlist';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import {
  ArrowLeft,
  Bookmark,
  Info,
  ChevronDown,
  ChevronUp,
  FileQuestion,
  TrendingUp,
  FileText,
  Calendar,
  Layers,
  BarChart3,
  BadgeCheck,
  Sparkles,
  ShieldAlert,
  ExternalLink,
} from 'lucide-react';
import { cn, formatIpoDateRange, formatDisplayDate } from '@/lib/utils';

interface PageProps {
  params: Promise<{ slug: string }>;
}

function subscribeToPopState(callback: () => void) {
  window.addEventListener('popstate', callback);
  return () => window.removeEventListener('popstate', callback);
}

function getFromSnapshot() {
  return new URLSearchParams(window.location.search).get('from');
}

function getServerSnapshot() {
  return null;
}

export default function IpoDetailPage({ params }: PageProps) {
  const resolvedParams = use(params);
  const { saved, toggle } = useIpoWatchlist();
  const [activeTab, setActiveTab] = useState<'overview' | 'gmp' | 'subscription' | 'dates' | 'listing'>('overview');
  const [isAboutExpanded, setIsAboutExpanded] = useState<boolean>(false);
  const [ipo, setIpo] = useState<IpoItem | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [logoError, setLogoError] = useState<boolean>(false);
  const fromTab = useSyncExternalStore(subscribeToPopState, getFromSnapshot, getServerSnapshot);

  const getBackDestination = () => {
    if (fromTab === 'allotment') return '/?tab=allotment';
    if (fromTab === 'settings') return '/?tab=settings';
    return '/';
  };

  useEffect(() => {
    let isMounted = true;
    async function loadIpo() {
      try {
        const res = await fetch('/api/ipos');
        if (res.ok) {
          const json = await res.json();
          if (json.data && Array.isArray(json.data) && isMounted) {
            const found = json.data.find((item: IpoItem) => item.slug === resolvedParams.slug);
            if (found) {
              setIpo(found);
            }
          }
        }
      } catch (err) {
        console.warn('Error loading IPO detail:', err);
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }
    loadIpo();
    return () => {
      isMounted = false;
    };
  }, [resolvedParams.slug]);


  if (isLoading) {
    return (
      <div className="ipo-shell ipo-detail min-h-screen p-4 font-sans flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-500 dark:text-slate-400">Loading IPO details...</p>
        </div>
      </div>
    );
  }

  if (!ipo) {
    return (
      <div className="ipo-shell ipo-detail min-h-screen p-4 font-sans flex flex-col items-center justify-center">
        <div className="max-w-md w-full p-8 text-center rounded-2xl bg-white dark:bg-[#161f30] border border-slate-200/80 dark:border-white/[0.08] shadow-xs space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
            <FileQuestion className="w-8 h-8 stroke-[1.75]" />
          </div>
          <div className="space-y-1">
            <h3 className="font-bold text-base text-slate-900 dark:text-white">
              IPO Not Found
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              The requested IPO offering could not be found or has not yet been ingested.
            </p>
          </div>
          <Link
            href={getBackDestination()}
            aria-label="Back to IPO Deals"
            className="inline-flex items-center justify-center py-2.5 px-6 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl transition-colors shadow-md"
          >
            {fromTab === 'allotment' ? 'Back to Allotment' : 'Back to All IPOs'}
          </Link>
        </div>
      </div>
    );
  }

  const currentIpo = ipo;

  return (
    <div className="ipo-shell ipo-detail min-h-screen pb-8 font-sans select-none">
      {/* 1. TOP HEADER */}
      <header className="ipo-topbar sticky top-0 z-40 px-4 py-3">
        <div className="max-w-2xl mx-auto flex items-center justify-between">
          <Link
            href={getBackDestination()}
            className="p-1.5 -ml-1.5 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>

          <div className="text-center font-bold text-sm text-slate-900 dark:text-white">
            {currentIpo.symbol}
          </div>

          <div className="flex items-center gap-1">
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* 2. MAIN DETAIL CONTAINER */}
      <main className="max-w-2xl mx-auto px-4 py-4 space-y-4">
        {/* COMPANY HERO BANNER */}
        <div className="ipo-card flex items-start gap-3.5 p-4 sm:p-6">
          {currentIpo.logoUrl && !logoError ? (
            <img
              src={currentIpo.logoUrl}
              alt={currentIpo.companyName}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setLogoError(true)}
              className="w-12 h-12 rounded-xl object-contain bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-1 shrink-0"
            />
          ) : (
            <div className="w-12 h-12 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-sm tracking-wider shadow-xs shrink-0">
              {currentIpo.companyName.substring(0, 2).toUpperCase()}
            </div>
          )}

          <div className="min-w-0 flex-1">
            <h1 className="font-extrabold text-2xl sm:text-3xl tracking-tight leading-tight">
              {currentIpo.companyName}
            </h1>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/50">
                {currentIpo.category === 'SME' ? 'SME' : 'Mainboard'}
              </span>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md border bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800/50">
                {currentIpo.status === 'OPEN'
                  ? 'Open'
                  : currentIpo.status === 'UPCOMING'
                  ? 'Upcoming'
                  : currentIpo.status === 'LISTED'
                  ? 'Listed'
                  : currentIpo.feedStage === 'PAST'
                  ? 'Listed'
                  : 'Closed'}
              </span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium block mt-1">
              {formatIpoDateRange(currentIpo.dates)}
            </span>
          </div>
          <button type="button" aria-pressed={saved.has(currentIpo.slug)} aria-label={saved.has(currentIpo.slug) ? 'Unsave IPO' : 'Save IPO'}
            className="ipo-field grid size-10 shrink-0 place-items-center cursor-pointer" onClick={() => toggle(currentIpo.slug)}>
            <Bookmark size={18} fill={saved.has(currentIpo.slug) ? 'currentColor' : 'none'} aria-hidden />
          </button>
        </div>

        {activeTab === 'overview' && <IpoQuickTools key={currentIpo.slug} ipo={currentIpo} />}

        {/* SUBTABS: Overview | GMP | Subscription | Dates | Listing */}
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-white/[0.08] text-xs font-bold">
          {(['overview', 'gmp', 'subscription', 'dates', 'listing'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={cn(
                'flex-1 py-2.5 text-center capitalize transition-colors relative cursor-pointer',
                activeTab === tab
                  ? 'text-blue-600 dark:text-blue-400 font-extrabold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
                {tab === 'gmp' ? 'Rumors' : tab}
              {activeTab === tab && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-600 dark:bg-blue-400 rounded-full" />
              )}
            </button>
          ))}
        </div>

        {/* ==================================================================== */}
        {/* SUBTAB 1: OVERVIEW */}
        {/* ==================================================================== */}
        {activeTab === 'overview' && (
          <div className="space-y-4">
            {/* Real Issue Details Grid */}
            <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-3">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Issue Particulars</span>
              </h3>

              <dl className="grid grid-cols-2 gap-3 text-xs">
                {([
                  ['priceBand', 'Price Band', currentIpo.priceBandMax
                    ? currentIpo.priceBandMin && currentIpo.priceBandMin !== currentIpo.priceBandMax
                      ? `₹${currentIpo.priceBandMin} – ₹${currentIpo.priceBandMax}`
                      : `₹${currentIpo.priceBandMax}`
                    : undefined],
                  ['issuePrice', 'Final Issue Price', currentIpo.issuePrice ? `₹${currentIpo.issuePrice}` : undefined],
                  ['lotSize', 'Lot Size', currentIpo.lotSize ? `${currentIpo.lotSize} shares` : undefined],
                  ['minInvestment', 'Min. Investment', currentIpo.minInvestment ? `₹${currentIpo.minInvestment.toLocaleString('en-IN')}` : undefined],
                  ['issueSize', 'Total Issue Size', currentIpo.issueSizeCrores != null ? `₹${currentIpo.issueSizeCrores} Cr` : undefined],
                  ['faceValue', 'Face Value', currentIpo.faceValue != null ? `₹${currentIpo.faceValue} per share` : undefined],
                  ['freshIssue', 'Fresh Issue', currentIpo.freshIssueCrores != null ? `₹${currentIpo.freshIssueCrores} Cr` : undefined],
                  ['offerForSale', 'Offer for Sale (OFS)', currentIpo.ofsCrores != null ? `₹${currentIpo.ofsCrores} Cr` : undefined],
                  ['listingExchange', 'Listing Exchange', currentIpo.listingExchange],
                  ['registrar', 'Registrar', currentIpo.registrar],
                ] satisfies [IssueResearchField, string, string | undefined][]).map(([field, label, providerValue]) => {
                  const awaitingPrice = field === 'issuePrice' && (currentIpo.status === 'OPEN' || currentIpo.status === 'UPCOMING');
                  const research = awaitingPrice ? undefined : currentIpo.issueResearch?.[field];
                  const value = providerValue ?? research?.value ?? (field === 'issuePrice' ? 'Awaiting confirmation' : 'Unavailable');
                  const provenanceField = field === 'freshIssue' ? 'freshIssueCrores' : field === 'offerForSale' ? 'ofsCrores' : field;
                  const provenance = currentIpo.sourceMetadata?.fields?.[provenanceField];
                  return (
                    <div key={field} className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#121826]">
                      <dt className="text-slate-500 dark:text-slate-400 text-[10px]">{label}</dt>
                      <dd className="font-bold text-slate-900 dark:text-white text-xs sm:text-sm mt-0.5 break-words">
                        {field === 'registrar' && providerValue && currentIpo.registrarUrl ? (
                          <a href={currentIpo.registrarUrl} target="_blank" rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline">
                            {value} <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : value}
                        {!providerValue && research?.approximate && <span className="ml-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">Approx. (AI)</span>}
                        {provenance && <span className="mt-1 block text-[10px] font-medium text-slate-400 dark:text-slate-500">Source: {provenance.official ? 'Official exchange document' : provenance.provider}</span>}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>

            {/* Quota Structure if available */}
            {(currentIpo.retailQuotaPercent != null || currentIpo.qibQuotaPercent != null || currentIpo.niiQuotaPercent != null) && (
              <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-2">
                <h4 className="font-bold text-xs text-slate-900 dark:text-white">
                  Reservation Quota
                </h4>
                <div className="grid grid-cols-3 gap-2 text-center text-xs font-numeric">
                  <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block">Retail</span>
                    <strong className="text-slate-900 dark:text-white">{currentIpo.retailQuotaPercent != null ? `${currentIpo.retailQuotaPercent}%` : '—'}</strong>
                  </div>
                  <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block">QIB</span>
                    <strong className="text-slate-900 dark:text-white">{currentIpo.qibQuotaPercent != null ? `${currentIpo.qibQuotaPercent}%` : '—'}</strong>
                  </div>
                  <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block">NII / HNI</span>
                    <strong className="text-slate-900 dark:text-white">{currentIpo.niiQuotaPercent != null ? `${currentIpo.niiQuotaPercent}%` : '—'}</strong>
                  </div>
                </div>
              </div>
            )}

            {/* Strengths if available */}
            {currentIpo.strengths && currentIpo.strengths.length > 0 && (
              <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-2">
                <h4 className="font-bold text-xs text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Company Strengths</span>
                </h4>
                <ul className="space-y-1.5 list-disc list-inside text-xs text-slate-600 dark:text-slate-300">
                  {currentIpo.strengths.map((str, i) => (
                    <li key={i} className="leading-snug">{str}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Risks if available */}
            {currentIpo.risks && currentIpo.risks.length > 0 && (
              <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-2">
                <h4 className="font-bold text-xs text-slate-900 dark:text-white flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-500" />
                  <span>Key Risks</span>
                </h4>
                <ul className="space-y-1.5 list-disc list-inside text-xs text-slate-600 dark:text-slate-300">
                  {currentIpo.risks.map((risk, i) => (
                    <li key={i} className="leading-snug">{risk}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Official Documents (DRHP / RHP) if available */}
            {(currentIpo.drhpUrl || currentIpo.rhpUrl) && (
              <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-2">
                <h4 className="font-bold text-xs text-slate-900 dark:text-white flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>SEBI Offer Documents</span>
                </h4>
                <div className="flex gap-2 text-xs">
                  {currentIpo.drhpUrl && (
                    <a
                      href={currentIpo.drhpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 font-semibold border border-blue-200 dark:border-blue-800/50 hover:underline inline-flex items-center gap-1"
                    >
                      View DRHP <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {currentIpo.rhpUrl && (
                    <a
                      href={currentIpo.rhpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 font-semibold border border-blue-200 dark:border-blue-800/50 hover:underline inline-flex items-center gap-1"
                    >
                      View RHP <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* About / Description Section */}
            <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-2">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                About {currentIpo.companyName}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {currentIpo.aiDescription || 'Unavailable — source-verified company research is not available for this IPO yet.'}
                {isAboutExpanded && (
                  <span className="block mt-2">
                    Category classification: {currentIpo.category} | Market Status: {currentIpo.status}
                  </span>
                )}
              </p>
              {currentIpo.aiResearchSources?.length ? (
                <ul className="flex flex-wrap gap-2 text-[11px] text-blue-600 dark:text-blue-400">
                  {currentIpo.aiResearchSources.map((source) => (
                    <li key={source.url}>
                      <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline">
                        {source.title}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
              <button
                type="button"
                onClick={() => setIsAboutExpanded(!isAboutExpanded)}
                className="text-xs font-bold text-blue-600 dark:text-blue-400 inline-flex items-center gap-1 cursor-pointer pt-1"
              >
                <span>{isAboutExpanded ? 'Read Less' : 'Read More'}</span>
                {isAboutExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        )}

        {/* ==================================================================== */}
        {/* SUBTAB 2: GMP TREND & ESTIMATES */}
        {/* ==================================================================== */}
        {activeTab === 'gmp' && (
          <div className="space-y-4">
            {currentIpo.gmp ? (
              <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-3">
                <h3 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>IPO Rumors</span>
                </h3>

                {currentIpo.gmp.isStale && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    This is a historical rumor quote, not a live update. {currentIpo.gmp.staleReason || 'The quote is stale'}.
                    {currentIpo.gmp.sourceTimestamp && (
                      <span className="ml-1 font-semibold">
                        Last updated {formatDisplayDate(currentIpo.gmp.sourceTimestamp, true)}.
                      </span>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block font-medium">Rumor premium</span>
                    <span
                      className={cn(
                        'text-xl font-black font-numeric block mt-0.5',
                        currentIpo.gmp.percentage < 0 ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'
                      )}
                    >
                      ₹{currentIpo.gmp.amount.toFixed(1)}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block font-medium">Rumor premium %</span>
                    <span
                      className={cn(
                        'text-xl font-black font-numeric block mt-0.5',
                        currentIpo.gmp.percentage < 0 ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'
                      )}
                    >
                      {currentIpo.gmp.percentage < 0 ? '' : '+'}{currentIpo.gmp.percentage.toFixed(1)}%
                    </span>
                  </div>
                </div>

                <div className="p-3 bg-slate-50 dark:bg-[#121826] rounded-xl flex items-center justify-between text-xs font-numeric">
                  <span className="text-slate-500 dark:text-slate-400 font-medium">Estimated Listing Price</span>
                  <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                    {currentIpo.gmp.estimatedListingPrice != null
                      ? `₹${currentIpo.gmp.estimatedListingPrice}`
                      : currentIpo.priceBandMax != null
                      ? `₹${currentIpo.priceBandMax + currentIpo.gmp.amount}`
                      : '—'}
                  </span>
                </div>

                {/* GMP Trend History Table */}
                {currentIpo.gmp.history && currentIpo.gmp.history.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 dark:border-white/[0.08] space-y-2">
                    <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                      Rumor quote timeline
                    </span>
                    <div className="space-y-1.5">
                      {currentIpo.gmp.history.map((pt, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-2 rounded-lg bg-slate-50 dark:bg-[#121826] text-xs font-numeric"
                        >
                          <span className="text-slate-500 dark:text-slate-400">
                            {formatDisplayDate(pt.date, true)}
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 dark:text-white">
                              ₹{pt.gmpAmount}
                            </span>
                            <span
                              className={cn(
                                'text-[11px] font-semibold',
                                pt.gmpPercentage < 0
                                  ? 'text-rose-500'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              )}
                            >
                              ({pt.gmpPercentage > 0 ? '+' : ''}{pt.gmpPercentage}%)
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                  <span>Quote Source</span>
                  <span className="font-numeric">
                    {currentIpo.gmp.source === 'IPO Guru' ? (
                      <a href="https://www.ipoguru.in/" className="underline">IPO Guru</a>
                    ) : currentIpo.gmp.source || 'Source unavailable'}
                  </span>
                </div>
                {currentIpo.gmp.sourceTimestamp && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Updated {new Intl.DateTimeFormat('en-IN', {
                      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
                    }).format(new Date(currentIpo.gmp.sourceTimestamp))} IST
                  </p>
                )}
              </div>
            ) : (
              <div className="bg-white dark:bg-[#161f30] p-8 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs text-center space-y-2">
                <TrendingUp className="w-8 h-8 text-slate-400 mx-auto stroke-[1.5]" />
                <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                  No rumor quotes available
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                  Grey market trading activity has not yet reported verified quotes for {currentIpo.companyName}.
                </p>
              </div>
            )}

            {/* Info Box */}
            <div className="rounded-2xl border border-blue-500/30 bg-blue-50 dark:bg-blue-950/30 p-3.5 flex items-start gap-2.5 text-xs text-blue-900 dark:text-blue-300">
              <Info className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400 mt-0.5" />
              <div className="leading-relaxed text-[11px]">
                Rumor quotes reflect unofficial market sentiment. We use these values in our listing-price
                analysis, and the actual exchange listing price may differ. See our{' '}
                <Link href="/terms" className="font-semibold underline">Terms and Conditions</Link>.
              </div>
            </div>
          </div>
        )}

        {/* ==================================================================== */}
        {/* SUBTAB 3: SUBSCRIPTION */}
        {/* ==================================================================== */}
        {activeTab === 'subscription' && (
          <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
                <BarChart3 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Bidding Subscription</span>
              </h3>
              {currentIpo.subscription?.lastUpdated && (
                <span className="text-[10px] text-slate-400 font-numeric">
                  Updated: {new Date(currentIpo.subscription.lastUpdated).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                </span>
              )}
            </div>

            {currentIpo.subscription ? (
              <div className="space-y-3">
                <SubscriptionGauge
                  qib={currentIpo.subscription.qib}
                  nii={currentIpo.subscription.niiTotal}
                  retail={currentIpo.subscription.retail}
                  total={currentIpo.subscription.total}
                />

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs pt-2 font-numeric">
                  {/* QIB */}
                  <div className="p-2.5 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block">QIB</span>
                    <strong className="text-slate-800 dark:text-white text-sm">
                      {currentIpo.subscription.qib != null ? `${currentIpo.subscription.qib}x` : '—'}
                    </strong>
                  </div>

                  {/* NII / HNI */}
                  <div className="p-2.5 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block">NII / HNI</span>
                    <strong className="text-slate-800 dark:text-white text-sm">
                      {currentIpo.subscription.niiTotal != null
                        ? `${currentIpo.subscription.niiTotal}x`
                        : currentIpo.subscription.bNii != null || currentIpo.subscription.sNii != null
                        ? `${((currentIpo.subscription.bNii || 0) + (currentIpo.subscription.sNii || 0)).toFixed(2)}x`
                        : '—'}
                    </strong>
                  </div>

                  {/* Retail */}
                  <div className="p-2.5 bg-slate-50 dark:bg-[#121826] rounded-xl">
                    <span className="text-[10px] text-slate-400 block">Retail</span>
                    <strong className="text-slate-800 dark:text-white text-sm">
                      {currentIpo.subscription.retail != null ? `${currentIpo.subscription.retail}x` : '—'}
                    </strong>
                  </div>

                  {/* Total */}
                  <div className="p-2.5 bg-blue-50 dark:bg-blue-950/40 rounded-xl border border-blue-200 dark:border-blue-800/50">
                    <span className="text-[10px] text-blue-600 dark:text-blue-400 block font-bold">Total</span>
                    <strong className="text-blue-600 dark:text-blue-400 font-black text-sm">
                      {currentIpo.subscription.total != null ? `${currentIpo.subscription.total}x` : '—'}
                    </strong>
                  </div>
                </div>

                {/* Extended categories if present */}
                {(currentIpo.subscription.bNii != null ||
                  currentIpo.subscription.sNii != null ||
                  currentIpo.subscription.employee != null ||
                  currentIpo.subscription.shareholder != null) && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs font-numeric pt-1">
                    {currentIpo.subscription.bNii != null && (
                      <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                        <span className="text-[10px] text-slate-400 block">bNII (&gt;10L)</span>
                        <strong className="text-slate-800 dark:text-white">{currentIpo.subscription.bNii}x</strong>
                      </div>
                    )}
                    {currentIpo.subscription.sNii != null && (
                      <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                        <span className="text-[10px] text-slate-400 block">sNII (2L-10L)</span>
                        <strong className="text-slate-800 dark:text-white">{currentIpo.subscription.sNii}x</strong>
                      </div>
                    )}
                    {currentIpo.subscription.employee != null && (
                      <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                        <span className="text-[10px] text-slate-400 block">Employee</span>
                        <strong className="text-slate-800 dark:text-white">{currentIpo.subscription.employee}x</strong>
                      </div>
                    )}
                    {currentIpo.subscription.shareholder != null && (
                      <div className="p-2 bg-slate-50 dark:bg-[#121826] rounded-xl">
                        <span className="text-[10px] text-slate-400 block">Shareholder</span>
                        <strong className="text-slate-800 dark:text-white">{currentIpo.subscription.shareholder}x</strong>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
                {currentIpo.status === 'UPCOMING'
                  ? 'Bidding has not opened yet. Subscription figures will appear after a provider publishes them.'
                  : currentIpo.status === 'OPEN'
                  ? 'No subscription snapshot is stored yet. Figures will appear when a provider reports them.'
                  : 'No subscription snapshot was captured while this offering was open.'}
              </p>
            )}
          </div>
        )}

        {/* ==================================================================== */}
        {/* SUBTAB 4: DATES */}
        {/* ==================================================================== */}
        {activeTab === 'dates' && (
          <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-3">
            <h3 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Offering Timeline</span>
            </h3>

            <div className="space-y-2 text-xs">
              {([
                ['offerStartDate', 'Open Date', currentIpo.dates?.offerStartDate],
                ['offerEndDate', 'Close Date', currentIpo.dates?.offerEndDate],
                ['allotmentDate', 'Allotment Date', currentIpo.dates?.allotmentDate],
                ['refundDate', 'Refund Date', currentIpo.dates?.refundDate || currentIpo.dates?.unblockingDate],
                ['listingDate', 'Listing Date', currentIpo.dates?.listingDate],
              ] as const).map(([field, label, dateValue]) => {
                const source = currentIpo.sourceMetadata?.fields?.[field];
                return (
                  <div key={field} className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-slate-50 dark:bg-[#121826]">
                    <span className="text-slate-600 dark:text-slate-400 font-medium">{label}</span>
                    <span className="text-right">
                      <strong className="font-numeric text-slate-900 dark:text-white">{formatDisplayDate(dateValue)}</strong>
                      {source?.indicative && (
                        <span className="ml-2 text-[10px] text-amber-700 dark:text-amber-300">
                          Indicative · <a href={source.source} target="_blank" rel="noopener noreferrer" className="underline">{source.provider}</a>
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ==================================================================== */}
        {/* SUBTAB 5: LISTING */}
        {/* ==================================================================== */}
        {activeTab === 'listing' && (
          <div className="bg-white dark:bg-[#161f30] p-4 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] shadow-xs space-y-3">
            <h3 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
              <BadgeCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Exchange Listing Results</span>
            </h3>

            {currentIpo.status === 'LISTED' || currentIpo.listing?.listingPrice != null ? (
              <div className="space-y-3">
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  {[
                    { label: 'Issue Price', result: formatPriceReturn(currentIpo.listing?.issuePrice ?? currentIpo.issuePrice) },
                    { label: 'Listing Price', result: formatPriceReturn(currentIpo.listing?.listingPrice, currentIpo.priceBandMax) },
                    { label: 'Current Price', result: formatPriceReturn(currentIpo.marketQuote?.ltp, currentIpo.priceBandMax) },
                    { label: 'Lot Size', result: { text: currentIpo.lotSize ? `${currentIpo.lotSize} shares` : '—', tone: '' } },
                    { label: 'Overall Sub.', result: { text: formatOverallSubscription(currentIpo), tone: '' } },
                  ].map(({ label, result }) => (
                    <div key={label} className="p-2.5 bg-slate-50 dark:bg-[#121826] rounded-xl">
                      <dt className="ipo-muted">{label}</dt>
                      <dd className={cn('font-numeric font-semibold text-sm break-words mt-1', result.tone)}>{result.text}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-xs ipo-muted">Returns are measured against the upper price band.</p>
                {currentIpo.marketQuote?.lastUpdated && (
                  <p className="text-xs ipo-muted">
                    Current price via {currentIpo.marketQuote.source ?? 'market data'}, saved{' '}
                    {new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(currentIpo.marketQuote.lastUpdated))} IST.
                  </p>
                )}

                <div className="grid grid-cols-2 gap-2 text-xs font-numeric">
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#121826]">
                    <span className="text-[10px] text-slate-400 block">Last Pre-Listing Rumor</span>
                    <strong className="text-slate-900 dark:text-white">
                      {formatLastPreListingGmp(currentIpo)}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#121826]">
                    <span className="text-[10px] text-slate-400 block">Rumor vs actual variance</span>
                    <strong className="text-slate-900 dark:text-white">
                      {currentIpo.listing?.gmpVariance != null ? `₹${currentIpo.listing.gmpVariance}` : '—'}
                    </strong>
                  </div>
                </div>


                <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-[#121826] text-xs font-numeric">
                  <span className="text-slate-500 dark:text-slate-400">Listing Date</span>
                  <strong className="text-slate-900 dark:text-white">{formatDisplayDate(currentIpo.dates?.listingDate)}</strong>
                </div>
              </div>
            ) : (
              <div className="py-6 text-center space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  This IPO has not listed on the exchange yet.
                </p>
                <p className="text-[11px] text-slate-400">
                  Actual listing price and gain % will be updated on {formatDisplayDate(currentIpo.dates?.listingDate) !== '—' ? formatDisplayDate(currentIpo.dates?.listingDate) : 'listing day'}.
                </p>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
