import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { meQuery } from "../../api/queries";
import { Card } from "../../components/card";
import { Dialog } from "../../components/dialog";
import { SettingRow } from "../../components/setting-row";
import { ErrorBox, Field, Tag } from "../../components/ui";
import { locale, localeNames, locales, storeLocale } from "../../i18n/locale";
import type { Locale } from "../../i18n/locale";
import { s } from "../../strings";
import { Banner } from "../../components/banner";
import { CopyButton } from "./copy-button";
import { ChangePasswordDialog } from "./password";
import { SelfBackupsCard } from "./self-backups";
import { SessionsCard } from "./sessions";

/**
 * The display language of this browser as one setting row; changing it
 * happens in a dialog and reloads the page in the new language.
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
      <SettingRow
        label={s.settings.accountPanel.languageTitle}
        value={
          <>
            {localeNames[locale]}
            <span className="set-note">{s.settings.accountPanel.languageHelp}</span>
          </>
        }
        action={
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            {s.settings.accountPanel.change}
          </button>
        }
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
            {refused && <Banner tone="bad">{s.settings.accountPanel.languageStorageError}</Banner>}
          </div>
        </Dialog>
      )}
    </>
  );
}

/** The password row: changing it happens in a dialog; the command stays as the way back when it is lost. */
function PasswordSettings() {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <SettingRow
        label={s.settings.accountPanel.passwordTitle}
        value={<span className="set-note">{s.settings.accountPanel.passwordHelp}</span>}
        action={
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            {s.settings.accountPanel.changePassword}
          </button>
        }
      />
      <SettingRow
        label={s.settings.accountPanel.recoveryTitle}
        value={
          <>
            <code>{s.settings.accountPanel.passwordCommand}</code>
            <span className="set-note">{s.settings.accountPanel.recoveryHelp}</span>
          </>
        }
        action={<CopyButton text={s.settings.accountPanel.passwordCommand} label={s.settings.accountPanel.copyCommand} />}
      />
      {editing && <ChangePasswordDialog onClose={() => setEditing(false)} />}
    </>
  );
}

/** Who is signed in, the display language, the password, the sessions of the account and LCM's own backups. The console is dark only, so there is no theme row. */
export function AccountPanel() {
  const me = useQuery(meQuery());
  return (
    <div className="set-narrow set-stack">
      <ErrorBox error={me.error} onRetry={() => void me.refetch()} />
      <Card flush>
        {me.data && (
          <SettingRow
            label={s.settings.accountPanel.signedInLabel}
            value={
              <>
                <b>{me.data.actor.name}</b> <Tag>{s.audit.kinds[me.data.actor.kind] ?? me.data.actor.kind}</Tag>
              </>
            }
          />
        )}
        <LanguageSetting />
        <PasswordSettings />
      </Card>
      <SessionsCard />
      <SelfBackupsCard />
    </div>
  );
}
