import React from 'react';
import { Ticket, History, User as UserIcon, ShieldCheck } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext.js';
import { useAuth } from '../context/AuthContext.js';
import { triggerHaptic } from '../utils/haptics.js';
import { LanguageSwitcher } from './LanguageSwitcher.js';

interface HeaderProps {
  currentTab: 'campaigns' | 'history' | 'my-tickets';
  onSelectTab: (tab: 'campaigns' | 'history' | 'my-tickets') => void;
  onOpenAdmin?: () => void;
}

export const Header: React.FC<HeaderProps> = React.memo(({ currentTab, onSelectTab, onOpenAdmin }) => {
  const { language, setLanguage, t } = useLanguage();
  const { user } = useAuth();

  const handleTabClick = (tab: 'campaigns' | 'history') => {
    triggerHaptic('light');
    onSelectTab(tab);
  };

  const displayName = user?.firstName || user?.username || 'Player';
  const rawTitle = t('appTitle').trim();
  const titleMatch = rawTitle.match(/^(.*?)\s+(Online House|Equb|Ekub)$/i);
  const primaryTitle = titleMatch ? titleMatch[1] : rawTitle;
  const secondaryTitle = titleMatch ? titleMatch[2] : null;

  return (
    <header className="sticky top-0 z-40 bg-[#080b10]/95 backdrop-blur-xl border-b border-[#1a2230] shadow-xl pt-safe select-none">
      <div className="max-w-4xl mx-auto px-2.5 sm:px-4 py-2 sm:py-2.5 flex items-center justify-between gap-1.5 sm:gap-2">
        {/* Brand */}
        <div
          className="flex items-center gap-2 sm:gap-2.5 cursor-pointer active:scale-95 transition-transform min-w-0"
          onClick={() => handleTabClick('campaigns')}
        >
          <div className="relative w-11 h-11 rounded-xl overflow-hidden p-0.5 bg-gradient-to-tr from-[#00d26a]/70 via-amber-400/50 to-[#00d26a]/50 shadow-md shadow-[#00d26a]/15 shrink-0">
            <img
              src="/logoah-128.png"
              alt="Abera Hailu Online House"
              loading="eager"
              decoding="async"
              width={44}
              height={44}
              className="w-full h-full object-cover rounded-[10px]"
            />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base md:text-lg font-black tracking-tight text-white leading-[1.12] font-display flex flex-col items-start">
              <span className="truncate max-w-full">{primaryTitle}</span>
              <span className="inline-flex items-center gap-1.5 mt-0.5">
                {secondaryTitle && <span>{secondaryTitle}</span>}
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded-full bg-[#0c251b] text-fulus-green font-black border border-[#123c2a] shrink-0 leading-none">
                  ETB
                </span>
              </span>
            </h1>
          </div>
        </div>

        {/* Right side: Interactive flag-pill language switcher + User badge + Operator shortcut */}
        <div className="flex items-center gap-1.5 shrink-0">
          <LanguageSwitcher language={language} onChangeLanguage={setLanguage} />

          {/* User badge */}
          <div className="flex items-center gap-1 px-1.5 sm:px-2 py-0.5 sm:py-1 rounded-lg bg-[#0e131b] border border-[#1a2230] text-[11px] sm:text-xs text-slate-300">
            <div className="w-3.5 h-3.5 rounded-full bg-[#0c251b] text-fulus-green flex items-center justify-center font-bold text-[10px]">
              <UserIcon className="w-2.5 h-2.5" />
            </div>
            <span className="max-w-[46px] sm:max-w-[75px] truncate font-medium text-[11px] sm:text-xs">
              {displayName}
            </span>
          </div>

          {/* Operator Console Shortcut (Rendered exclusively for verified Admin/Superadmin accounts) */}
          {onOpenAdmin && (
            <button
              onClick={() => {
                triggerHaptic('medium');
                onOpenAdmin();
              }}
              className="flex items-center gap-1 px-1.5 sm:px-2.5 py-0.5 sm:py-1 rounded-lg bg-[#0c251b] border border-[#123c2a] hover:bg-[#123c2a] text-[#00d26a] text-[11px] sm:text-xs font-bold transition-all active:scale-95 shadow-xs shadow-[#00d26a]/15"
              title="Switch to Operator & Admin Console"
              aria-label="Switch to Operator & Admin Console"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#00d26a] shrink-0" />
              <span className="hidden sm:inline text-[11px] font-extrabold uppercase tracking-wider">Console</span>
            </button>
          )}
        </div>
      </div>

      {/* Navigation tabs */}
      <div className="max-w-4xl mx-auto px-3 sm:px-4 flex items-center gap-1.5 border-t border-[#1a2230] pt-1.5 pb-1.5">
        <button
          onClick={() => handleTabClick('campaigns')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition-all active:scale-98 ${
            currentTab === 'campaigns'
              ? 'bg-[#0c251b] text-fulus-green border border-[#123c2a] shadow-sm'
              : 'text-fulus-muted hover:text-white hover:bg-[#0e131b]'
          }`}
        >
          <Ticket className="w-4 h-4" />
          <span>{t('campaigns')}</span>
        </button>

        <button
          onClick={() => handleTabClick('history')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs sm:text-sm font-bold transition-all active:scale-98 ${
            currentTab === 'history'
              ? 'bg-[#0c251b] text-fulus-green border border-[#123c2a] shadow-sm'
              : 'text-fulus-muted hover:text-white hover:bg-[#0e131b]'
          }`}
        >
          <History className="w-4 h-4" />
          <span>{t('myTickets')}</span>
        </button>
      </div>
    </header>
  );
});

