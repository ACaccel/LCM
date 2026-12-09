import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { client, unwrap } from "../api/client";
import { EventStream } from "../api/events";
import type { Actor } from "../api/types";
import { CommandPalette } from "../components/command-palette";
import { LiveContext } from "../live";
import { s } from "../strings";

const items: { to: string; label: string; end?: boolean; also?: string[] }[] = [
  { to: "/", label: s.nav.home, end: true },
  // The topology view belongs to resources, so it keeps that entry active.
  { to: "/resources", label: s.nav.resources, also: ["/topology"] },
  { to: "/automation", label: s.nav.automation },
  { to: "/security", label: s.nav.security },
  { to: "/history", label: s.nav.history },
  { to: "/settings", label: s.nav.settings },
];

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

export function Shell({ actor, children }: { actor: Actor; children: ReactNode }) {
  const live = useEventStream();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  usePaletteShortcut(openPalette);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const logout = useMutation({
    mutationFn: () => unwrap(client.POST("/auth/logout")),
    onSettled: () => {
      qc.clear();
      void navigate("/login", { replace: true });
    },
  });

  return (
    <div className="shell">
      <nav aria-label={s.nav.main}>
        <div className="brand">{s.appName}</div>
        {items.map((i) => (
          <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => `navlink${isActive || i.also?.some((p) => pathname.startsWith(p)) ? " active" : ""}`}>
            {i.label}
          </NavLink>
        ))}
        <div className="nav-foot">
          <button type="button" className="palette-hint" onClick={openPalette}>
            <kbd>{s.palette.hintKeys}</kbd> {s.palette.hintLabel}
          </button>
          <span title={live === "open" ? s.live.connected : s.live.reconnecting}>
            <span className={`live-dot ${live === "open" ? "on" : "retry"}`} aria-hidden="true" />
            {live === "open" ? s.live.connected : live === "connecting" ? s.live.connecting : s.live.reconnecting}
          </span>
          <span title={s.account.signedInAs}>{actor.name}</span>
          <button type="button" className="btn small" onClick={() => logout.mutate()}>
            {s.account.logout}
          </button>
        </div>
      </nav>
      <main>
        <LiveContext.Provider value={live}>{children}</LiveContext.Provider>
      </main>
      <CommandPalette open={paletteOpen} onClose={closePalette} />
    </div>
  );
}
