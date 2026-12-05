import React from 'react';
import { ShieldCheck, CheckCircle, HelpCircle, MessageCircle } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext.js';

export const AboutView: React.FC = () => {
  const { t } = useLanguage();

  const handleContactSupport = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const supportUrl = 'https://t.me/Milk2992';
    try {
      const tg = (
        window as unknown as {
          Telegram?: {
            WebApp?: {
              openTelegramLink?: (url: string) => void;
              openLink?: (url: string) => void;
            };
          };
        }
      )?.Telegram?.WebApp;
      if (tg?.openTelegramLink) {
        e.preventDefault();
        tg.openTelegramLink(supportUrl);
        return;
      }
      if (tg?.openLink) {
        e.preventDefault();
        tg.openLink(supportUrl);
      }
    } catch {
      // fallback to default anchor navigation
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-3 sm:px-4 py-3 sm:py-5 space-y-4 pb-safe-dock">
      {/* Main Info Card */}
      <div className="fulus-card p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3.5">
          <div className="relative w-12 h-12 rounded-2xl overflow-hidden p-0.5 bg-gradient-to-tr from-[#00d26a]/50 via-amber-400/30 to-[#00d26a]/40 shadow-lg shadow-[#00d26a]/20 shrink-0">
            <img
              src="/logoah-128.png"
              alt="Abera Hailu House Equb"
              width={48}
              height={48}
              className="w-full h-full object-cover rounded-[14px]"
            />
          </div>
          <div>
            <h2 className="text-lg font-black text-white tracking-tight">{t('appTitle')}</h2>
            <p className="text-xs text-fulus-muted">{t('appMotto')}</p>
          </div>
        </div>

        <p className="text-xs text-fulus-muted leading-relaxed">
          {t('aboutIntro')}
        </p>

        <div className="space-y-2.5 pt-1">
          <h3 className="text-sm font-black text-white">{t('aboutHowItWorksTitle')}</h3>
          <p className="text-xs text-fulus-muted leading-relaxed">
            {t('aboutHowItWorksDesc')}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2.5 pt-1">
          <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-[#131923] border border-[#1a2230]">
            <CheckCircle className="w-4 h-4 text-[#00d26a] mt-0.5 shrink-0" />
            <div>
              <h4 className="text-xs font-bold text-white">{t('aboutFairTitle')}</h4>
              <p className="text-[11px] text-fulus-muted mt-0.5 leading-relaxed">
                {t('aboutFairDesc')}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-[#131923] border border-[#1a2230]">
            <ShieldCheck className="w-4 h-4 text-[#00d26a] mt-0.5 shrink-0" />
            <div>
              <h4 className="text-xs font-bold text-white">{t('aboutInstantTitle')}</h4>
              <p className="text-[11px] text-fulus-muted mt-0.5 leading-relaxed">
                {t('aboutInstantDesc')}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Support Card */}
      <div className="fulus-card p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#0c251b] border border-[#123c2a] flex items-center justify-center shrink-0">
            <MessageCircle className="w-5 h-5 text-[#00d26a]" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-white">{t('aboutNeedHelp')}</h3>
            <p className="text-xs text-fulus-muted truncate">{t('aboutContactSupport')}</p>
          </div>
        </div>

        <a
          href="https://t.me/Milk2992"
          target="_blank"
          rel="noopener noreferrer"
          onClick={handleContactSupport}
          className="fulus-btn-primary shrink-0 px-3.5 py-2 text-xs font-bold"
        >
          {t('aboutContactBtn')}
        </a>
      </div>

      {/* Rules & Guarantees Card */}
      <div className="fulus-card p-5 space-y-3">
        <div className="flex items-center gap-2">
          <HelpCircle className="w-4 h-4 text-[#00d26a] shrink-0" />
          <h3 className="text-sm font-black text-white">{t('aboutRulesTitle')}</h3>
        </div>

        <ul className="space-y-2 text-xs text-fulus-muted list-disc pl-4 leading-relaxed">
          <li>{t('aboutRule1')}</li>
          <li>{t('aboutRule2')}</li>
          <li>{t('aboutRule3')}</li>
        </ul>
      </div>
    </div>
  );
};
