import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import english from './english.json';

export type Locale = 'zh-CN' | 'en-US';

interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (zh: string, en: string) => string;
}

const STORAGE_KEY = 'tape.locale';
const DEFAULT_LOCALE: Locale = 'zh-CN';
const LocaleContext = createContext<LocaleContextValue | null>(null);

function readLocale(): Locale {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'en-US' ? 'en-US' : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, updateLocale] = useState<Locale>(readLocale);

  const setLocale = useCallback((nextLocale: Locale) => {
    updateLocale(nextLocale);
    try {
      window.localStorage.setItem(STORAGE_KEY, nextLocale);
    } catch {
      // The current locale still applies when storage is unavailable.
    }
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo<LocaleContextValue>(() => ({
    locale,
    setLocale,
    t: (zh, en) => locale === 'en-US' ? en : zh,
  }), [locale, setLocale]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  const value = useContext(LocaleContext);
  if (!value) {
    throw new Error('useLocale must be used within LocaleProvider');
  }
  return value;
}

export function Localized({ children }: { children: (t: LocaleContextValue['t']) => ReactNode }) {
  const { t } = useLocale();
  return <>{children(t)}</>;
}

const englishCopy: Readonly<Record<string, string>> = english;

export function interfaceText(locale: Locale, text: string, ...values: unknown[]): string {
  const translation = locale === 'en-US' && Object.hasOwn(englishCopy, text) ? englishCopy[text] : text;
  return values.length
    ? translation.replace(/\{(\d+)\}/g, (match, index: string) =>
      Number(index) < values.length ? String(values[Number(index)]) : match)
    : translation;
}

export function useUiCopy() {
  const { locale } = useLocale();
  return useCallback((text: string, ...values: unknown[]) => interfaceText(locale, text, ...values), [locale]);
}
