/**
 * The UI language of this browser. The choice is stored per browser (not per
 * account) and read once when the page loads; changing it reloads the page.
 */
export type Locale = "zh-TW" | "en";

export const locales: readonly Locale[] = ["zh-TW", "en"];

/** Each language named in itself, so it is recognizable whatever the current language. */
export const localeNames: Record<Locale, string> = { "zh-TW": "繁體中文", en: "English" };

const storageKey = "lcm.lang";

/** The stored language; English when nothing (or nothing valid) is stored or storage is unavailable. */
export function storedLocale(): Locale {
  try {
    return window.localStorage.getItem(storageKey) === "zh-TW" ? "zh-TW" : "en";
  } catch {
    return "en";
  }
}

/** Stores the language for this browser; false when the browser refuses storage. */
export function storeLocale(next: Locale): boolean {
  try {
    window.localStorage.setItem(storageKey, next);
    return true;
  } catch {
    return false;
  }
}

/** The language of this page load. */
export const locale: Locale = storedLocale();

/** The BCP 47 tag for Intl formatting and collation. */
export const intlLocale = locale === "en" ? "en-US" : "zh-TW";

/** The value of the document's lang attribute. */
export const htmlLang = locale === "en" ? "en" : "zh-Hant";
