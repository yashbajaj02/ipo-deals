'use client';

/**
 * ==============================================================================
 * IPO DEALS — MOBILE FINTECH EXPERIENCE (MATCHING USER REFERENCE DESIGN)
 * ==============================================================================
 * Clean, high-density mobile interface with:
 * - Header: [Category Title] + Filter (SlidersHorizontal) + Search
 * - Tabs: Upcoming | Current | Closed | Past
 * - Compact IPO cards with OPEN status, same-design action pill, & 3-column stats
 * - Card clicks directly to comprehensive details (/ipos/[slug])
 * - System Default / Light / Dark theme preference switcher in Settings
 * ==============================================================================
 */

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { MarketPulse } from '@/components/ipo/MarketPulse';
import { searchIpos } from '@/lib/ipo-search';
import { uniqueIpoOfferings } from '@/lib/unique-ipo-offerings';
import { useIpoWatchlist } from '@/lib/use-ipo-watchlist';
import { IpoCard } from '@/components/ipo/IpoCard';
import { BottomNav, TabType } from '@/components/layout/BottomNav';
import { SettingsView } from '@/components/settings/SettingsView';
import type { IpoFeedStage, IpoItem } from '@/types/ipo';
import { AllotmentIpoSummary } from '@/lib/data/ipos';
import { InlineSelect } from '@/components/ui/InlineSelect';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import {
  TrendingUp,
  Search,
  X,
  FileQuestion,
  Bookmark,
  ArrowUpRight,
  Landmark,
  RefreshCw,
} from 'lucide-react';
import { cn, compareIpoByDateAsc } from '@/lib/utils';

export type CategoryFilterType = 'MAINBOARD' | 'SME' | 'ALL';

const lifecycleTabs = [
  { id: 'UPCOMING', label: 'Upcoming' },
  { id: 'CURRENT', label: 'Current' },
  { id: 'CLOSED', label: 'Closed' },
  { id: 'PAST', label: 'Listed IPOs' },
] as const;



export default function HomePage() {
  // Bottom Navigation tab: 'ipos' (default) | 'allotment' | 'settings'
  const [activeTab, setActiveTab] = useState<TabType>('ipos');

  // Category Filter: Mainboard (Default) | SME | All
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterType>('MAINBOARD');
  const { saved, toggle } = useIpoWatchlist();
  const [savedOnly, setSavedOnly] = useState(false);
  const [sortOrder, setSortOrder] = useState('schedule');


  // Lifecycle Subtabs: Upcoming | Current (Default) | Closed | Past
  const [activeSubTab, setActiveSubTab] = useState<IpoFeedStage>('CURRENT');

  // Sync client-only state from URL params and localStorage after mount
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const tab = urlParams.get('tab');
        if (tab === 'allotment') setActiveTab('allotment');
        else if (tab === 'settings') setActiveTab('settings');

        const savedSeg = localStorage.getItem('ipo_pref_default_segment');
        if (savedSeg === 'Mainboard') setCategoryFilter('MAINBOARD');
        else if (savedSeg === 'SME') setCategoryFilter('SME');
        else if (savedSeg === 'All') setCategoryFilter('ALL');

        const savedTab = localStorage.getItem('ipo_pref_default_tab');
        if (savedTab === 'Upcoming' || savedTab === 'Upcoming IPO') setActiveSubTab('UPCOMING');
        else if (savedTab === 'Listed' || savedTab === 'Past IPO') setActiveSubTab('PAST');
        else if (savedTab === 'Closed IPO') setActiveSubTab('CLOSED');
        else if (savedTab === 'Current IPO') setActiveSubTab('CURRENT');
      } catch {}
    });
  }, []);

  // Listen for browser back/forward navigation (popstate)
  useEffect(() => {
    const onPopState = () => {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const tab = urlParams.get('tab');
        if (tab === 'allotment') setActiveTab('allotment');
        else if (tab === 'settings') setActiveTab('settings');
        else setActiveTab('ipos');
      } catch {}
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleTabChange = (newTab: TabType) => {
    setActiveTab(newTab);
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        if (newTab === 'ipos') {
          url.searchParams.delete('tab');
        } else {
          url.searchParams.set('tab', newTab);
        }
        window.history.pushState({}, '', url.toString());
      } catch {}
    }
  };

  // Search state
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');


  // Allotment Checker state (Strict 7-Day Server-Side Window)
  const [allotmentIpos, setAllotmentIpos] = useState<{
    mainboard: AllotmentIpoSummary[];
    sme: AllotmentIpoSummary[];
    all: AllotmentIpoSummary[];
  }>({ mainboard: [], sme: [], all: [] });
  const [allotmentLoading, setAllotmentLoading] = useState<boolean>(true);
  const [allotmentSymbol, setAllotmentSymbol] = useState<string>('');
  // Real Database IPOs State (Main Catalog for Current/Upcoming/Past)
  const [iposData, setIposData] = useState<IpoItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const [ipoLoadError, setIpoLoadError] = useState(false);

  async function fetchCatalog() {
    const res = await fetch('/api/ipos');
    if (!res.ok) throw new Error('Unable to load IPOs');
    const json = await res.json();
    if (!json.success || !Array.isArray(json.data)) throw new Error('Invalid IPO response');
    return json.data as IpoItem[];
  }

  const loadDatabaseIpos = async () => {
    setIsLoading(true);
    setIpoLoadError(false);
    try {
      setIposData(await fetchCatalog());
    } catch {
      setIpoLoadError(true);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    let isMounted = true;
    async function initFetch() {
      try {
        const data = await fetchCatalog();
        if (isMounted) setIposData(data);
      } catch {
        if (isMounted) setIpoLoadError(true);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }
    initFetch();

    return () => {
      isMounted = false;
    };
  }, []);

  // Fetch strictly 7-day allotment window offerings
  useEffect(() => {
    let isMounted = true;
    async function loadAllotmentOfferings() {
      try {
        const res = await fetch('/api/allotment/ipos');
        if (res.ok) {
          const json = await res.json();
          if (json.data && isMounted) {
            const rows = Array.isArray(json.data.all) ? json.data.all as AllotmentIpoSummary[] : [];
            const all = uniqueIpoOfferings(rows, (ipo) =>
              3 * Number(Boolean(ipo.registrarUrl)) + Number(Boolean(ipo.registrar)) + Number(Boolean(ipo.logoUrl)));
            setAllotmentIpos({
              all,
              mainboard: all.filter((ipo) => ipo.category === 'MAINBOARD'),
              sme: all.filter((ipo) => ipo.category === 'SME'),
            });
            if (all[0]) setAllotmentSymbol((prev) => prev || all[0].slug);
          }
        }
      } catch (err) {
        console.warn('Error loading allotment offerings:', err);
      } finally {
        if (isMounted) {
          setAllotmentLoading(false);
        }
      }
    }
    loadAllotmentOfferings();

    return () => {
      isMounted = false;
    };
  }, []);


  const catalogIpos = useMemo(() => uniqueIpoOfferings(iposData, (ipo) =>
    Number(Boolean(ipo.logoUrl)) + 2 * Number(Boolean(ipo.gmp)) +
    2 * Number(Boolean(ipo.subscription)) + Number(Boolean(ipo.registrarUrl))
  ), [iposData]);

  const searching = searchOpen && searchQuery.trim().length > 0;
  const searchResults = useMemo(() => searching ? searchIpos(catalogIpos, searchQuery) : [], [catalogIpos, searchQuery, searching]);

  const processedIpos = useMemo(() => {
    const result = (savedOnly ? iposData : catalogIpos).filter((ipo) => {
      if (savedOnly) return saved.has(ipo.slug);
      return (categoryFilter === 'ALL' || ipo.category === categoryFilter) && ipo.feedStage === activeSubTab;
    });

    if (sortOrder === 'gmp' || sortOrder === 'subscription') {
      const value = (ipo: IpoItem) => sortOrder === 'gmp' ? ipo.gmp?.percentage : ipo.subscription?.total;
      return result.sort((a, b) => {
        const left = value(a);
        const right = value(b);
        if (left == null) return right == null ? compareIpoByDateAsc(a, b) : 1;
        if (right == null) return -1;
        return right - left || compareIpoByDateAsc(a, b);
      });
    }
    if (sortOrder === 'name') return result.sort((a, b) => a.companyName.localeCompare(b.companyName));
    if (sortOrder === 'latest' || activeSubTab === 'PAST') {
      const date = (ipo: IpoItem) => ipo.pastDate ?? ipo.dates.offerStartDate ?? '';
      return result.sort((a, b) => date(b).localeCompare(date(a)) || a.companyName.localeCompare(b.companyName));
    }
    return result.sort(compareIpoByDateAsc);
  }, [iposData, catalogIpos, categoryFilter, activeSubTab, savedOnly, saved, sortOrder]);

  return (
    <div className="ipo-shell min-h-screen font-sans antialiased pb-28">
      {/* ───────────────────────────────────────────────────────────── */}
      {/* 1. TOP HEADER (MATCHING SCREENSHOT 1 & 2) */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'settings' ? (
        <header className="ipo-topbar sticky top-0 z-40 px-4 py-3">
          <div className="w-full max-w-lg md:max-w-6xl mx-auto flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <span className="ipo-wordmark-icon"><TrendingUp size={19} aria-hidden /></span>
              <span className="ipo-wordmark">IPO Deals</span>
            </div>
            <ThemeToggle />
          </div>
        </header>
      ) : (
        <header className="ipo-topbar sticky top-0 z-40 px-4 py-3">
          <div className="w-full max-w-lg md:max-w-6xl mx-auto flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <span className="ipo-wordmark-icon"><TrendingUp size={19} aria-hidden /></span>
              <span className="ipo-wordmark">IPO Deals</span>
            </div>

            {/* Action icons: Search & Animated Sun-Moon Theme Toggle */}
            <div className="flex items-center gap-2">
              {/* Search Toggle */}
              {activeTab === 'ipos' && <button
                type="button"
                onClick={() => {
                  setSearchOpen((prev) => !prev);
                  if (searchOpen) setSearchQuery('');
                }}
                aria-label="Search"
                className={cn(
                  'p-2 rounded-xl transition-colors cursor-pointer',
                  searchOpen
                    ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
                )}
              >
                <Search className="w-5 h-5 stroke-[1.8]" />
              </button>}

              {/* Animated Sun → Moon Theme Toggle */}
              <ThemeToggle />
            </div>
          </div>

          {/* Expandable Search Input */}
          {activeTab === 'ipos' && searchOpen && (
            <div className="w-full max-w-lg md:max-w-6xl mx-auto mt-2.5">
              <div className="relative flex items-center">
                <Search className="absolute left-3 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search all IPOs by company or symbol"
                  aria-label="Search all IPOs"
                  autoFocus
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 dark:bg-[#121826] border border-slate-200 dark:border-white/[0.1] rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400 transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear IPO search"
                    className="absolute right-2.5 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

        </header>
      )}


      {/* ───────────────────────────────────────────────────────────── */}
      {/* 2. MAIN CONTENT AREA */}
      {/* ───────────────────────────────────────────────────────────── */}
      <main className="w-full max-w-lg md:max-w-6xl mx-auto px-4 sm:px-6 py-5 space-y-5">
        {/* ==================================================================== */}
        {/* TAB 1: IPOS FEED (SCREENSHOT DESIGN) */}
        {/* ==================================================================== */}
        {activeTab === 'ipos' && (
          <div className="space-y-4">
            <MarketPulse ipos={catalogIpos} onSelect={(tab) => {
              setActiveSubTab(tab);
              setCategoryFilter('ALL');
              setSavedOnly(false);
            }} />
            {!searching && (
            <section className="ipo-controls" aria-label="IPO filters">
              <div className="ipo-segments">
                {lifecycleTabs.map(({ id, label }) => (
                  <button key={id} type="button" aria-pressed={!savedOnly && activeSubTab === id}
                    onClick={() => { setActiveSubTab(id); setSavedOnly(false); }}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="ipo-filter-row">
                <button type="button" className="ipo-field inline-flex items-center gap-1 cursor-pointer" aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}>
                  <Bookmark size={15} fill={savedOnly ? 'currentColor' : 'none'} aria-hidden /> Saved
                </button>
                <div>
                  {!savedOnly && (
                    <InlineSelect label="IPO category" value={categoryFilter} onChange={setCategoryFilter} align="start"
                      options={[{ value: 'ALL', label: 'All boards' }, { value: 'MAINBOARD', label: 'Mainboard' }, { value: 'SME', label: 'SME' }]} />
                  )}
                  <InlineSelect label="Sort IPOs" value={sortOrder} onChange={setSortOrder} options={[
                    { value: 'schedule', label: 'By schedule' },
                    { value: 'latest', label: 'Newest first' },
                    { value: 'gmp', label: activeSubTab === 'PAST' ? 'Highest last rumor' : 'Highest rumor' },
                    { value: 'subscription', label: 'Most subscribed' },
                    { value: 'name', label: 'Company A–Z' },
                  ]} />
                </div>
              </div>
            </section>
            )}
            <p className="ipo-muted text-sm" aria-live="polite">
              {isLoading ? 'Loading IPOs' : searching
                ? `${searchResults.length} ${searchResults.length === 1 ? 'match' : 'matches'} across all IPO tabs and boards`
                : `${processedIpos.length} ${processedIpos.length === 1 ? 'IPO' : 'IPOs'}`}
            </p>
            {isLoading ? (
              <div className="py-20 text-center space-y-3">
                <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
                <p className="text-xs text-slate-500 dark:text-slate-400">Loading IPO offerings...</p>
              </div>
            ) : ipoLoadError ? (
              <div className="ipo-card p-6 text-center space-y-3" role="alert">
                <p>IPO data could not be loaded.</p>
                <button type="button" className="ipo-field" onClick={loadDatabaseIpos}>Try again</button>
              </div>
            ) : searching && searchResults.length > 0 ? (
              <div className="grid grid-cols-1 sm:[grid-template-columns:repeat(auto-fill,minmax(300px,1fr))] gap-3 sm:gap-4">
                {searchResults.map(({ ipo, approximate }) => {
                  const stage = lifecycleTabs.find((tab) => tab.id === ipo.feedStage);
                  return (
                    <div key={ipo.slug} className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {stage && <button type="button" className="ipo-field px-2 cursor-pointer font-semibold"
                          aria-label={`View ${ipo.companyName} in ${stage.label}`} onClick={() => {
                            setActiveSubTab(stage.id);
                            setCategoryFilter('ALL');
                            setSavedOnly(false);
                            setSearchQuery('');
                            setSearchOpen(false);
                          }}>{stage.label} <ArrowUpRight className="inline size-3" aria-hidden /></button>}
                        {approximate && <span className="ipo-muted">Similar name</span>}
                      </div>
                      <IpoCard ipo={ipo} isListedView={ipo.status === 'LISTED'} saved={saved.has(ipo.slug)} onToggleSave={() => toggle(ipo.slug)} />
                    </div>
                  );
                })}
              </div>
            ) : searching || processedIpos.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-white dark:bg-[#161f30] border border-slate-200/80 dark:border-white/[0.08] shadow-xs space-y-3 max-w-md mx-auto">
                <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
                  <FileQuestion className="w-6 h-6 stroke-[1.75]" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                    {!searching && savedOnly ? 'No saved IPOs here' : 'No IPOs found'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                    {searching
                      ? `No matches for "${searchQuery.trim()}" across the current IPO catalog.`
                      : savedOnly ? 'Use the bookmark on an IPO to save it on this device.' : 'There are no IPOs matching this view.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    if (searching) return;
                    setCategoryFilter('ALL');
                    setSavedOnly(false);
                    setSortOrder('schedule');
                    loadDatabaseIpos();
                  }}
                  className="inline-flex items-center gap-1.5 py-2 px-4 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-xs rounded-xl transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{searching ? 'Clear search' : 'Reset Filters'}</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:[grid-template-columns:repeat(auto-fill,minmax(300px,1fr))] gap-3 sm:gap-4">
                {processedIpos.map((ipo) => (
                  <IpoCard
                    key={ipo.slug}
                    ipo={ipo}
                    isListedView={ipo.status === 'LISTED'}
                    saved={saved.has(ipo.slug)}
                    onToggleSave={() => toggle(ipo.slug)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* ==================================================================== */}
        {/* TAB 2: ALLOTMENT / PANS CHECKER (STRICT 7-DAY SERVER-SIDE WINDOW) */}
        {/* ==================================================================== */}
        {activeTab === 'allotment' && (() => {
          const company = allotmentIpos.all.find((ipo) => ipo.slug === allotmentSymbol) ?? allotmentIpos.all[0];
          const registrarUrl = company?.registrarUrl?.startsWith('https://') ? company.registrarUrl : undefined;

          return (
            <section className="space-y-4 max-w-xl mx-auto">
              <div className="market-pulse market-pulse-compact">
                <div className="market-pulse-content">
                  <div className="market-pulse-label"><Landmark size={16} aria-hidden /> Registrar lookup</div>
                  <h1>IPO allotment</h1>
                </div>
              </div>
              <div className="ipo-card p-5 space-y-4">
                {allotmentLoading ? <p>Loading eligible IPOs…</p> : !company ? (
                  <p>No IPOs closed in the past seven days.</p>
                ) : (
                  <>
                    <label htmlFor="allotment-ipo" className="block text-sm font-bold">Select an IPO</label>
                    <InlineSelect id="allotment-ipo" label="Select IPO" value={company.slug}
                      onChange={setAllotmentSymbol} align="start"
                      options={allotmentIpos.all.map((ipo) => ({ value: ipo.slug, label: ipo.companyName }))} />
                    <dl className="grid grid-cols-2 gap-3 text-sm">
                      <div><dt className="ipo-muted">Registrar</dt><dd className="font-semibold">{company.registrar || 'Awaiting details'}</dd></div>
                      <div><dt className="ipo-muted">Allotment date</dt><dd className="font-semibold">{company.dates.allotmentDate || 'To be announced'}</dd></div>
                    </dl>
                    {registrarUrl ? (
                      <a href={registrarUrl} target="_blank" rel="noopener noreferrer" className="ipo-primary-button">
                        Check on registrar site <ArrowUpRight size={17} aria-hidden />
                      </a>
                    ) : <div className="space-y-2">
                      <p className="text-sm ipo-muted">A registrar link is unavailable. Use the exchange where you applied.</p>
                      <div className="flex flex-wrap gap-2">
                        <a href="https://www.nseindia.com/static/invest/check-trades-bids-verify-ipo-bids" target="_blank" rel="noopener noreferrer" className="ipo-field inline-flex items-center gap-1 text-sm font-semibold">
                          NSE bid verification <ArrowUpRight size={15} aria-hidden />
                        </a>
                        <a href="https://www.bseindia.com/investors/appli_check.aspx" target="_blank" rel="noopener noreferrer" className="ipo-field inline-flex items-center gap-1 text-sm font-semibold">
                          BSE application status <ArrowUpRight size={15} aria-hidden />
                        </a>
                      </div>
                    </div>}
                    <Link href={`/ipos/${company.slug}?from=allotment`} className="block text-sm font-bold text-teal-700 dark:text-teal-300">View IPO details</Link>
                  </>
                )}
              </div>
            </section>
          );
        })()}

        {activeTab === 'settings' && (
          <div className="w-full">
            <SettingsView />
          </div>
        )}
      </main>

      {/* ───────────────────────────────────────────────────────────── */}
      {/* 3. BOTTOM NAVIGATION BAR */}
      {/* ───────────────────────────────────────────────────────────── */}
      <BottomNav
        activeTab={activeTab}
        onTabChange={handleTabChange}
      />
    </div>
  );
}
