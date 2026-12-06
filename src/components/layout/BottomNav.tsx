'use client';

import React from 'react';
import { TrendingUp, Calendar, Settings } from 'lucide-react';
import { cn } from '@/lib/utils';

export type TabType = 'ipos' | 'allotment' | 'settings';

interface BottomNavProps {
  activeTab: TabType;
  onTabChange: (tab: TabType) => void;
}

export function BottomNav({
  activeTab,
  onTabChange,
}: BottomNavProps) {
  const tabs = [
    {
      id: 'ipos' as TabType,
      label: 'IPOs',
      icon: TrendingUp,
    },
    {
      id: 'allotment' as TabType,
      label: 'Allotment',
      icon: Calendar,
    },
    {
      id: 'settings' as TabType,
      label: 'Settings',
      icon: Settings,
    },
  ];

  return (
    <nav
      aria-label="Bottom Navigation"
      style={{ bottom: 'max(.75rem, env(safe-area-inset-bottom, 0px))' }}
      className="ipo-nav-dock fixed left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-[25rem] p-1.5"
    >
      <div className="w-full max-w-lg mx-auto flex items-center justify-around h-12 gap-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;

          return (
            <button
              key={tab.id}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onTabChange(tab.id)}
              className={cn(
                'flex items-center gap-1.5 justify-center flex-1 h-full rounded-xl transition-colors duration-150 cursor-pointer',
                !isActive && 'hover:bg-[var(--ipo-raised)]'
              )}
            >
              <div
                className={cn(
                  'flex items-center justify-center'
                )}
              >
                <Icon
                  className={cn(
                    'w-5 h-5 transition-transform duration-150',
                    isActive && 'scale-105 stroke-[2.2]'
                  )}
                />
              </div>
              <span
                className={cn(
                  'text-xs font-bold'
                )}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
