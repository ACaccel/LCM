import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { meQuery } from "../../api/queries";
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
      <h2>{s.settings.accountPanel.title}</h2>
      <Async q={me}>
        {(d) => (
          <dl className="kv">
            <dt>{s.settings.accountPanel.user}</dt>
            <dd>{d.actor.name}</dd>
            <dt>{s.settings.accountPanel.kind}</dt>
            <dd>{d.actor.kind}</dd>
          </dl>
        )}
      </Async>
      <h3>{s.settings.accountPanel.passwordTitle}</h3>
      <p>{s.settings.accountPanel.passwordHelp}</p>
      <pre className="block">{s.settings.accountPanel.passwordCommand}</pre>
      <LanguageSetting />
    </div>
  );
}
