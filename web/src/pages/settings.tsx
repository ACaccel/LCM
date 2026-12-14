import { Navigate, useParams } from "react-router";
import { PageHeader } from "../components/page-header";
import { Tabs } from "../components/tabs";
import { s } from "../strings";
import { AccountPanel } from "./settings/account";
import { ApiPanel } from "./settings/api";
import { NotificationsPanel } from "./settings/notifications";
import "../styles/settings.css";

const TABS = ["account", "api", "notifications"] as const;
type Tab = (typeof TABS)[number];

export function SettingsPage() {
  const { tab } = useParams();
  if (tab === undefined) return <Navigate replace to="/settings/account" />;
  const active: Tab = (TABS as readonly string[]).includes(tab) ? (tab as Tab) : "account";
  return (
    <div className="page">
      <PageHeader title={s.settings.title} summary={s.settings.about} />
      <Tabs label={s.settings.title} base="/settings" active={active} tabs={TABS.map((id) => ({ id, label: s.settings.tabs[id] }))} />
      {active === "account" && <AccountPanel />}
      {active === "api" && <ApiPanel />}
      {active === "notifications" && <NotificationsPanel />}
    </div>
  );
}
