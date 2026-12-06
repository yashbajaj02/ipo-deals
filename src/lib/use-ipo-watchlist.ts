'use client';

import { useMemo, useSyncExternalStore } from 'react';

const storageKey = 'ipo-deals-watchlist';
const eventName = 'ipo-watchlist-update';
const empty = '[]';

function subscribe(listener: () => void) {
  window.addEventListener('storage', listener);
  window.addEventListener(eventName, listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener(eventName, listener);
  };
}

function snapshot() {
  try {
    return localStorage.getItem(storageKey) ?? empty;
  } catch {
    return empty;
  }
}

function parse(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function useIpoWatchlist() {
  const serialized = useSyncExternalStore(subscribe, snapshot, () => empty);
  const saved = useMemo(() => new Set(parse(serialized)), [serialized]);

  function toggle(slug: string) {
    const items = new Set(parse(snapshot()));
    if (items.has(slug)) items.delete(slug);
    else items.add(slug);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...items]));
      window.dispatchEvent(new Event(eventName));
    } catch {
      // Storage can be unavailable in a restricted browser.
    }
  }

  return { saved, toggle };
}
