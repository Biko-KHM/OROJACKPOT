import React from 'react';
import { Home, History, Info } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics.js';

export type NavTab = 'home' | 'tickets' | 'about';

interface BottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
}

export const BottomNav: React.FC<BottomNavProps> = React.memo(({ activeTab, onSelectTab }) => {
  const tabs = [
    { id: 'home' as const, label: 'Online House', icon: Home },
    { id: 'tickets' as const, label: 'My Tickets', icon: History },
    { id: 'about' as const, label: 'About', icon: Info },
  ];

  const handleTabClick = (tab: NavTab, e: React.MouseEvent<HTMLButtonElement>) => {
    // Clear pointer/touch focus immediately so mobile WebViews never linger with a focus box
    if (e.detail > 0) {
      e.currentTarget.blur();
    }
    triggerHaptic('selection');
    onSelectTab(tab);
  };

  return (
    <div className="fixed bottom-[max(0.625rem,env(safe-area-inset-bottom,0px))] left-0 right-0 z-40 max-w-sm sm:max-w-md mx-auto px-3 sm:px-4 pointer-events-none select-none">
      <nav
        className="pointer-events-auto relative w-full rounded-full bg-[#0b111a]/95 backdrop-blur-xl border border-[#223042]/90 shadow-[0_10px_28px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.05)] px-2 py-1 grid grid-cols-3 items-center select-none"
        role="navigation"
        aria-label="Bottom Navigation"
      >
        {tabs.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => handleTabClick(id, e)}
              style={{ WebkitTapHighlightColor: 'transparent', outline: 'none' }}
              className="appearance-none bg-transparent hover:bg-transparent active:bg-transparent focus:bg-transparent border-0 rounded-full flex flex-col items-center justify-center gap-[2px] py-0.5 px-1 cursor-pointer select-none [-webkit-user-select:none] [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] outline-none focus:outline-none focus-visible:outline-none active:outline-none ring-0 focus:ring-0 focus-visible:ring-0 transform-gpu transition-transform duration-150 ease-out active:scale-95"
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
            >
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ease-out pointer-events-none select-none ${
                  isActive
                    ? 'bg-gradient-to-tr from-[#00d26a] via-[#12e87a] to-[#34ffa8] text-[#041910] shadow-[0_3px_12px_rgba(0,210,106,0.42)] scale-100'
                    : 'bg-transparent text-[#7d8da3] hover:text-[#cbd5e1] scale-95'
                }`}
              >
                <Icon className="w-[15px] h-[15px] stroke-[2.2]" />
              </span>
              <span
                className={`text-[10px] leading-none tracking-tight transition-colors duration-200 pointer-events-none select-none ${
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
});
