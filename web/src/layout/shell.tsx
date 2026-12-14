import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { NavLink, useNavigate } from "react-router";
import { client, unwrap } from "../api/client";
import { EventStream } from "../api/events";
import type { Actor } from "../api/types";
import { CommandPalette } from "../components/command-palette";
import { LiveContext } from "../live";
import { s } from "../strings";
import { useNavCounts } from "./nav-counts";
import type { CountedSection, NavCounts } from "./nav-counts";

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
  counted?: CountedSection;
}

/** The two groups of the navigation, in visual (and keyboard) order, with a divider between them. */
const groups: NavItem[][] = [
  [
    { to: "/", label: s.nav.home, end: true },
    { to: "/resources", label: s.nav.resources, counted: "resources" },
  ],
  [
    { to: "/automation", label: s.nav.automation, counted: "automation" },
    { to: "/security", label: s.nav.security, counted: "security" },
    { to: "/history", label: s.nav.history },
  ],
];

/** Settings concern LCM itself and sit at the bottom, above the connection status. */
const settingsItem: NavItem = { to: "/settings", label: s.nav.settings };

function NavEntry({ item, counts }: { item: NavItem; counts: NavCounts }) {
  const c = item.counted ? counts[item.counted] : undefined;
  return (
    <NavLink to={item.to} end={item.end} className={({ isActive }) => `navlink${isActive ? " active" : ""}`}>
      {item.label}
      {c && (
        <span className={`count${c.tone === "warn" ? " warn" : ""}`} aria-label={s.ui.nav.attention(c.count)}>
          {c.count}
        </span>
      )}
    </NavLink>
  );
}

/** Runs the tab's single event connection for as long as the shell is mounted. */
function useEventStream() {
  const qc = useQueryClient();
  const stream = useMemo(() => new EventStream(qc), [qc]);
  useEffect(() => {
    stream.start();
    return () => stream.stop();
  }, [stream]);
  return useSyncExternalStore(stream.subscribe, stream.getSnapshot);
}

/** Ctrl K or Cmd K opens the command palette from any page. */
function usePaletteShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

/**
 * The frame of every page: the left navigation with search on top, the six
 * sections with the number of their open attention items, and the live
 * connection and the signed-in user at the bottom.
 */
export function Shell({ actor, children }: { actor: Actor; children: ReactNode }) {
  const live = useEventStream();
  const counts = useNavCounts();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  usePaletteShortcut(openPalette);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const logout = useMutation({
    mutationFn: () => unwrap(client.POST("/auth/logout")),
    onSettled: () => {
      qc.clear();
      void navigate("/login", { replace: true });
    },
  });
  const connected = live === "open";

  return (
    <div className="shell">
      <nav aria-label={s.nav.main}>
        <div className="brand">{s.appName}</div>
        <button type="button" className="nav-search" onClick={openPalette}>
          <span>{s.palette.hintLabel}</span>
          <kbd>{s.palette.hintKeys}</kbd>
        </button>
        {groups.map((group, i) => (
          <div key={group[0]?.to} className="nav-group">
            {i > 0 && <hr className="nav-divider" />}
            {group.map((item) => (
              <NavEntry key={item.to} item={item} counts={counts} />
            ))}
          </div>
        ))}
        <div className="nav-settings">
          <NavEntry item={settingsItem} counts={counts} />
        </div>
        <div className="nav-foot">
          <span className={`live ${connected ? "on" : "retry"}`} role="status" title={connected ? s.live.connected : s.live.reconnecting}>
            <span className="live-dot" aria-hidden="true" />
            {connected ? s.live.connected : live === "connecting" ? s.live.connecting : s.live.reconnecting}
          </span>
          <span className="who">
            <span title={s.account.signedInAs}>{actor.name}</span>
            <button type="button" className="btn link" onClick={() => logout.mutate()}>
              {s.account.logout}
            </button>
          </span>
        </div>
      </nav>
      <main>
        <LiveContext.Provider value={live}>{children}</LiveContext.Provider>
      </main>
      <CommandPalette open={paletteOpen} onClose={closePalette} />
    </div>
  );
}
