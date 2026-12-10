import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Language } from '../translations/index.js';
import { triggerHaptic } from '../utils/haptics.js';

interface LanguageOption {
  code: Language;
  shortLabel: string;
  name: string;
  ariaLabel: string;
}

const LANGUAGE_OPTIONS: LanguageOption[] = [
  {
    code: 'en',
    shortLabel: 'ENG',
    name: 'English',
    ariaLabel: 'Select English',
  },
  {
    code: 'om',
    shortLabel: 'AO',
    name: 'Afaan Oromoo',
    ariaLabel: 'Select Afaan Oromoo',
  },
  {
    code: 'am',
    shortLabel: 'አማ',
    name: 'አማርኛ',
    ariaLabel: 'Select Amharic',
  },
];

const FlagBadge: React.FC<{ language: Language; sizeClass?: string }> = ({
  language,
  sizeClass = 'w-5 h-5',
}) => {
  const clipId = useId();

  if (language === 'en') {
    return (
      <svg
        viewBox="0 0 24 24"
        className={`${sizeClass} rounded-full shrink-0 ring-1 ring-white/25 shadow-xs`}
        aria-hidden="true"
      >
        <defs>
          <clipPath id={clipId}>
            <circle cx="12" cy="12" r="12" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <rect width="24" height="24" fill="#ffffff" />
          <rect y="0" width="24" height="2.4" fill="#dc2626" />
          <rect y="4.8" width="24" height="2.4" fill="#dc2626" />
          <rect y="9.6" width="24" height="2.4" fill="#dc2626" />
          <rect y="14.4" width="24" height="2.4" fill="#dc2626" />
          <rect y="19.2" width="24" height="2.4" fill="#dc2626" />
          <rect width="12.5" height="12" fill="#1d4ed8" />
          <circle cx="3.2" cy="3.2" r="0.8" fill="#ffffff" />
          <circle cx="6.4" cy="3.2" r="0.8" fill="#ffffff" />
          <circle cx="9.6" cy="3.2" r="0.8" fill="#ffffff" />
          <circle cx="4.8" cy="6" r="0.8" fill="#ffffff" />
          <circle cx="8" cy="6" r="0.8" fill="#ffffff" />
          <circle cx="3.2" cy="8.8" r="0.8" fill="#ffffff" />
          <circle cx="6.4" cy="8.8" r="0.8" fill="#ffffff" />
          <circle cx="9.6" cy="8.8" r="0.8" fill="#ffffff" />
        </g>
      </svg>
    );
  }

  if (language === 'om') {
    // Oromia tricolor (Red, White with green Oda emblem circle, Black)
    return (
      <svg
        viewBox="0 0 24 24"
        className={`${sizeClass} rounded-full shrink-0 ring-1 ring-white/25 shadow-xs`}
        aria-hidden="true"
      >
        <defs>
          <clipPath id={clipId}>
            <circle cx="12" cy="12" r="12" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <rect y="0" width="24" height="8" fill="#dc2626" />
          <rect y="8" width="24" height="8" fill="#f8fafc" />
          <rect y="16" width="24" height="8" fill="#0f172a" />
          <circle cx="12" cy="11.2" r="2.8" fill="#15803d" />
          <rect x="11.2" y="12.2" width="1.6" height="3.2" fill="#78350f" />
        </g>
      </svg>
    );
  }

  // Amharic / Ethiopian tricolor (Green, Yellow, Red with center blue circle & gold star ring)
  return (
    <svg
      viewBox="0 0 24 24"
      className={`${sizeClass} rounded-full shrink-0 ring-1 ring-white/25 shadow-xs`}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="12" cy="12" r="12" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect y="0" width="24" height="8" fill="#16a34a" />
        <rect y="8" width="24" height="8" fill="#facc15" />
        <rect y="16" width="24" height="8" fill="#dc2626" />
        <circle cx="12" cy="12" r="4.2" fill="#1d4ed8" />
        <circle cx="12" cy="12" r="2.2" fill="none" stroke="#facc15" strokeWidth="1" />
      </g>
    </svg>
  );
};

interface LanguageSwitcherProps {
  language: Language;
  onChangeLanguage: (lang: Language) => void;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  language,
  onChangeLanguage,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const activeOption =
    LANGUAGE_OPTIONS.find((opt) => opt.code === language) ?? LANGUAGE_OPTIONS[0];

  useEffect(() => {
    if (!isOpen) return;

    const handleOutsideEvent = (event: MouseEvent | TouchEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        document.contains(target) &&
        containerRef.current &&
        !containerRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideEvent);
    document.addEventListener('touchstart', handleOutsideEvent);
    document.addEventListener('click', handleOutsideEvent);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideEvent);
      document.removeEventListener('touchstart', handleOutsideEvent);
      document.removeEventListener('click', handleOutsideEvent);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleToggle = () => {
    triggerHaptic('light');
    setIsOpen((prev) => !prev);
  };

  const handleSelect = (lang: Language) => {
    triggerHaptic('selection');
    onChangeLanguage(lang);
    setIsOpen(false);
  };

  return (
    <div ref={containerRef} className="relative" aria-label="Language Selector">
      <button
        type="button"
        onClick={handleToggle}
        aria-label={`Language Selector: ${activeOption.name}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={`group flex items-center gap-1.5 rounded-full pl-1.5 pr-2 py-1 text-[11px] font-extrabold tracking-wide transition-all duration-150 active:scale-95 shadow-sm border ${
          isOpen
            ? 'bg-[#0c251b] border-[#00d26a]/70 text-[#00d26a] ring-1 ring-[#00d26a]/20'
            : 'bg-[#121923] hover:bg-[#17212e] border-[#243246] hover:border-[#00d26a]/50 text-white'
        }`}
      >
        <FlagBadge language={activeOption.code} sizeClass="w-4 h-4" />
        <span className="leading-none">{activeOption.shortLabel}</span>
        <ChevronDown
          className={`w-3 h-3 transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-[#00d26a]' : 'text-slate-400 group-hover:text-white'
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="menu"
          aria-label="Choose Language"
          className="absolute right-0 mt-1.5 w-[164px] rounded-xl bg-[#0e131b]/95 backdrop-blur-xl border border-[#243246] shadow-2xl shadow-black/80 p-1 z-50 animate-in fade-in zoom-in-95 duration-150"
        >
          <div className="space-y-0.5">
            {LANGUAGE_OPTIONS.map((option) => {
              const isSelected = option.code === language;
              return (
                <button
                  key={option.code}
                  type="button"
                  role="menuitem"
                  onClick={() => handleSelect(option.code)}
                  aria-label={option.ariaLabel}
                  className={`w-full flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-left transition-all active:scale-[0.98] border ${
                    isSelected
                      ? 'bg-[#0c251b] border-[#123c2a] text-white'
                      : 'border-transparent text-slate-300 hover:bg-[#151e2b] hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FlagBadge language={option.code} sizeClass="w-4 h-4" />
                    <span className="text-[11px] font-bold truncate leading-none">
                      {option.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`w-7 text-center text-[9px] font-black py-0.5 rounded ${
                        isSelected
                          ? 'bg-[#00d26a]/20 text-[#00d26a]'
                          : 'bg-[#131923] text-slate-400'
                      }`}
                    >
                      {option.shortLabel}
                    </span>
                    <span className="w-3 flex items-center justify-center">
                      {isSelected && <Check className="w-3 h-3 text-[#00d26a]" />}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
