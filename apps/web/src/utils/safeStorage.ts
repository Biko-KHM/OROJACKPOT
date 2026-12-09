const memoryFallback = new Map<string, string>();

function readStorage(kind: 'localStorage' | 'sessionStorage', key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const store = window[kind];
    if (store) {
      const val = store.getItem(key);
      if (val !== null) return val;
      return memoryFallback.get(`${kind}:${key}`) ?? null;
    }
  } catch {
    // WebView or private browsing mode may throw SecurityError
  }
  return memoryFallback.get(`${kind}:${key}`) ?? null;
}

function writeStorage(kind: 'localStorage' | 'sessionStorage', key: string, value: string): void {
  if (typeof window === 'undefined') {
    memoryFallback.set(`${kind}:${key}`, value);
    return;
  }
  try {
    const store = window[kind];
    if (store) {
      store.setItem(key, value);
      memoryFallback.delete(`${kind}:${key}`);
      return;
    }
  } catch {
    // QuotaExceededError or SecurityError — fallback map preserves session state
  }
  memoryFallback.set(`${kind}:${key}`, value);
}

function removeStorage(kind: 'localStorage' | 'sessionStorage', key: string): void {
  memoryFallback.delete(`${kind}:${key}`);
  if (typeof window === 'undefined') return;
  try {
    window[kind]?.removeItem(key);
  } catch {
    // ignore storage security restriction
  }
}

export function clearSafeStorageFallback(): void {
  memoryFallback.clear();
}

export const safeLocalStorage = {
  getItem: (key: string) => readStorage('localStorage', key),
  setItem: (key: string, value: string) => writeStorage('localStorage', key, value),
  removeItem: (key: string) => removeStorage('localStorage', key),
};

export const safeSessionStorage = {
  getItem: (key: string) => readStorage('sessionStorage', key),
  setItem: (key: string, value: string) => writeStorage('sessionStorage', key, value),
  removeItem: (key: string) => removeStorage('sessionStorage', key),
};

/**
 * Copies text reliably across both modern browsers and older mobile WebViews
 * where navigator.clipboard may be unavailable or denied.
 */
export async function safeCopyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
