import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { meQuery } from "../../api/queries";
import { Dialog } from "../../components/dialog";
import { Line, Lines } from "../../components/layout-blocks";
import { ErrorBox, Field, Tag } from "../../components/ui";
import { locale, localeNames, locales, storeLocale } from "../../i18n/locale";
import type { Locale } from "../../i18n/locale";
import { s } from "../../strings";

/**
 * The display language of this browser as one line; changing it happens in a
 * dialog and reloads the page in the new language.
 */
export function LanguageSetting({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState<Locale>(locale);
  const [refused, setRefused] = useState(false);
  function apply() {
    if (choice === locale) return setEditing(false);
    if (storeLocale(choice)) reload();
    else setRefused(true);
  }
  return (
    <>
      <Line
        label={s.settings.accountPanel.languageTitle}
        value={localeNames[locale]}
        control={{
          label: s.settings.accountPanel.change,
          onClick: () => setEditing(true),
        }}
      />
      {editing && (
        <Dialog
          title={s.settings.accountPanel.languageTitle}
          onClose={() => setEditing(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEditing(false)}>
                {s.common.cancel}
              </button>
              <button type="button" className="btn primary" onClick={apply}>
                {s.common.save}
              </button>
            </>
          }
        >
          <div className="stack">
            <Field label={s.settings.accountPanel.languageTitle} htmlFor="ui-language" hint={s.settings.accountPanel.languageHelp}>
              <select id="ui-language" value={choice} onChange={(e) => setChoice(e.target.value as Locale)} data-autofocus>
                {locales.map((l) => (
                  <option key={l} value={l} lang={l === "en" ? "en" : "zh-Hant"}>
                    {localeNames[l]}
                  </option>
                ))}
              </select>
            </Field>
            {refused && <p className="banner error">{s.settings.accountPanel.languageStorageError}</p>}
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Who is signed in, the display language, and where the password is changed. */
export function AccountPanel() {
  const me = useQuery(meQuery());
  return (
    <div className="narrow">
      <ErrorBox error={me.error} onRetry={() => void me.refetch()} />
      <div className="card">
        <Lines>
          {me.data && (
            <Line
              label={s.settings.accountPanel.signedInLabel}
              value={
                <span>
                  <b>{me.data.actor.name}</b> <Tag>{s.audit.kinds[me.data.actor.kind] ?? me.data.actor.kind}</Tag>
                </span>
              }
            />
          )}
          <LanguageSetting />
          <Line
            label={s.settings.accountPanel.passwordTitle}
            value={
              <>
                <code>{s.settings.accountPanel.passwordCommand}</code>
                <span className="meta block">{s.settings.accountPanel.passwordHelp}</span>
              </>
            }
          />
        </Lines>
      </div>
    </div>
  );
}
