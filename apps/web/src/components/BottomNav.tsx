import React from 'react';
import { Home, History, Info } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics.js';

export type NavTab = 'home' | 'tickets' | 'about';

interface BottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
}

export const BottomNav: React.FC<BottomNavProps> = ({ activeTab, onSelectTab }) => {
  const tabs = [
    { id: 'home' as const, label: 'Lotteries', icon: Home },
    { id: 'tickets' as const, label: 'My Tickets', icon: History },
    { id: 'about' as const, label: 'About', icon: Info },
  ];

  const handleTabClick = (tab: NavTab) => {
    triggerHaptic('selection');
    onSelectTab(tab);
  };

  return (
    <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] left-0 right-0 z-40 max-w-sm sm:max-w-md mx-auto px-3 sm:px-4 pointer-events-none select-none">
      <nav
        className="pointer-events-auto relative w-full rounded-full bg-[#0b111a]/95 backdrop-blur-xl border border-[#223042] shadow-[0_12px_32px_rgba(0,0,0,0.88)] px-3 py-2 flex items-center justify-between select-none"
        role="navigation"
        aria-label="Bottom Navigation"
      >
        {tabs.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleTabClick(id)}
              className="flex-1 flex flex-col items-center justify-center gap-1 py-0.5 transition-all duration-200 active:scale-95 focus:outline-none"
              title={label}
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
            >
              <span
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-all duration-200 ${
                  isActive
                    ? 'bg-gradient-to-tr from-[#00d26a] via-[#12e87a] to-[#34ffa8] text-[#041910] shadow-[0_4px_16px_rgba(0,210,106,0.45)]'
                    : 'bg-transparent text-[#7d8da3] hover:text-[#cbd5e1]'
                }`}
              >
                <Icon className="w-[18px] h-[18px] stroke-[2.2]" />
              </span>
              <span
                className={`text-[11px] leading-none tracking-tight transition-colors duration-200 ${
                  isActive ? 'font-bold text-white' : 'font-medium text-[#7d8da3]'
                }`}
              >
                {label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
