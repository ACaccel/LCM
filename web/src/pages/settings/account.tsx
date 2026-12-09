import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { meQuery } from "../../api/queries";
import { Disclosure } from "../../components/disclosure";
import { StatusLine } from "../../components/status-line";
import { Async } from "../../components/ui";
import { locale, localeNames, locales, storeLocale } from "../../i18n/locale";
import type { Locale } from "../../i18n/locale";
import { s } from "../../strings";

/** The display language of this browser; changing it reloads the page in the new language. */
export function LanguageSetting({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const [refused, setRefused] = useState(false);
  function choose(next: Locale) {
    if (next === locale) return;
    if (storeLocale(next)) reload();
    else setRefused(true);
  }
  return (
    <>
      <h3>
        <label htmlFor="ui-language">{s.settings.accountPanel.languageTitle}</label>
      </h3>
      <p>{s.settings.accountPanel.languageHelp}</p>
      <select id="ui-language" value={locale} onChange={(e) => choose(e.target.value as Locale)}>
        {locales.map((l) => (
          <option key={l} value={l} lang={l === "en" ? "en" : "zh-Hant"}>
            {localeNames[l]}
          </option>
        ))}
      </select>
      {refused && <p className="banner error">{s.settings.accountPanel.languageStorageError}</p>}
    </>
  );
}

export function AccountPanel() {
  const me = useQuery(meQuery());
  return (
    <div className="stack narrow">
      <Async q={me}>{(d) => <StatusLine tone="ok" headline={s.settings.accountPanel.signedIn(d.actor.name)} facts={[d.actor.kind]} />}</Async>
      <LanguageSetting />
      <Disclosure summary={s.settings.accountPanel.passwordTitle}>
        <p>{s.settings.accountPanel.passwordHelp}</p>
        <pre className="block">{s.settings.accountPanel.passwordCommand}</pre>
      </Disclosure>
    </div>
  );
}
