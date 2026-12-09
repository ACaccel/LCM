import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { useNavigate } from "react-router";
import { client, unwrap } from "../api/client";
import { actionQuery, policiesQuery, qk, resourceQuery, resourcesQuery } from "../api/queries";
import type { ActionName } from "../api/types";
import { actionLabel } from "../lib/actions";
import { formatTime } from "../lib/format";
import { actionChoices, actionHref, matchesAll, searchTokens, splitQuery } from "../lib/palette";
import { triggersText } from "../lib/automation";
import { healthView, runStatusView } from "../lib/status";
import { s } from "../strings";
import { useToast } from "./toast";

type Section = keyof typeof s.palette.sections;

interface Entry {
  id: string;
  section: Section;
  label: string;
  hint?: ReactNode;
  run: () => void;
}

const LIMIT = { resources: 6, policies: 5 };
/** Resources whose actions are listed: each costs one request for its detail. */
const ACTION_RESOURCES = 3;
const POLL_MS = 2000;
const POLL_LIMIT = 300;

const PAGES: { to: string; label: () => string }[] = [
  { to: "/", label: () => s.nav.home },
  { to: "/resources", label: () => s.nav.resources },
  { to: "/automation", label: () => s.nav.automation },
  { to: "/security", label: () => s.nav.security },
  { to: "/history", label: () => s.nav.history },
  ...(["tokens", "sources", "ownership", "locks", "connections", "account"] as const).map((tab) => ({
    to: `/settings/${tab}`,
    label: () => s.palette.settingsPage(s.settings.tabs[tab]),
  })),
];

/**
 * A quick action started from the palette outlives the palette itself: the
 * result arrives in a toast once the server finishes the action.
 */
function useQuickAction() {
  const qc = useQueryClient();
  const toast = useToast();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const start = useMutation({
    mutationFn: ({ resource, action }: { resource: string; action: ActionName }) =>
      unwrap(client.POST("/resources/{resource}/actions/{action}", { params: { path: { resource, action } }, body: {} })),
  });

  async function watch(id: string, verb: string, resource: string) {
    for (let i = 0; i < POLL_LIMIT && alive.current; i++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!alive.current) return;
      try {
        const a = await qc.fetchQuery({ ...actionQuery(id), staleTime: 0 });
        if (a.status === "running") continue;
        if (a.status === "succeeded") toast.success(s.palette.finished(verb, resource));
        else toast.error(s.palette.failed(verb, resource, a.error));
        void qc.invalidateQueries({ queryKey: qk.resource(resource) });
        return;
      } catch {
        // A failed poll is retried until the limit; the resource page has the full history.
      }
    }
  }

  return (resource: string, action: ActionName) => {
    const verb = actionLabel(action);
    start.mutate(
      { resource, action },
      {
        onSuccess: (r) => {
          if (!("actionId" in r)) return;
          toast.success(s.palette.started(verb, resource));
          void watch(r.actionId, verb, resource);
        },
        onError: (e) => toast.error(s.palette.failed(verb, resource, e.message)),
      },
    );
  };
}

/** Rows grouped by section, in the order the sections are declared. */
function groupBySection(entries: readonly Entry[]): { section: Section; entries: Entry[] }[] {
  const order = Object.keys(s.palette.sections) as Section[];
  return order.flatMap((section) => {
    const list = entries.filter((e) => e.section === section);
    return list.length > 0 ? [{ section, entries: list }] : [];
  });
}

/**
 * Ctrl K: jump to a resource, policy or page, or start an action, from any
 * page. The component stays mounted so a started action can report its result;
 * the dialog and its data exist only while the palette is open.
 */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const runQuick = useQuickAction();
  return open ? <PaletteDialog onClose={onClose} runQuick={runQuick} /> : null;
}

function PaletteDialog({ onClose, runQuick }: { onClose: () => void; runQuick: (resource: string, action: ActionName) => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const resources = useQuery(resourcesQuery());
  const policies = useQuery(policiesQuery());

  const { verbs, names } = splitQuery(query);
  const tokens = searchTokens(query);
  // A lone action word ("restart") may also be the start of a name, so it still searches names.
  const nameTokens = names.length > 0 ? names : tokens;

  const resourceMatches = (resources.data ?? []).filter((r) => matchesAll(`${r.name} ${s.resourceType[r.type] ?? r.type} ${r.type}`, nameTokens));

  // Actions come from the resource's own detail, which knows what is available now.
  const actionSources = names.length > 0 ? resourceMatches.slice(0, ACTION_RESOURCES) : [];
  const details = useQueries({
    queries: actionSources.map((r) => resourceQuery(r.name)),
    combine: (results) => results.map((r) => r.data),
  });

  const go = (to: string) => () => {
    onClose();
    void navigate(to);
  };
  const entries: Entry[] = [];
  for (const r of resourceMatches.slice(0, LIMIT.resources)) {
    entries.push({
      id: `resource:${r.name}`,
      section: "resources",
      label: r.name,
      hint: s.palette.meta(s.resourceType[r.type] ?? r.type, healthView(r.health).label),
      run: go(`/resources/${encodeURIComponent(r.name)}`),
    });
  }
  for (const detail of details) {
    if (!detail) continue;
    for (const c of actionChoices(detail, verbs)) {
      const verb = actionLabel(c.action);
      entries.push({
        id: `action:${c.resource}:${c.action}`,
        section: "actions",
        label: c.direct ? s.palette.runAction(verb, c.resource) : s.palette.confirmAction(verb, c.resource),
        hint: c.direct ? s.palette.directHint : s.palette.confirmHint,
        run: c.direct
          ? () => {
              onClose();
              runQuick(c.resource, c.action);
            }
          : go(actionHref(c.resource, c.action)),
      });
    }
  }
  const policyMatches = (policies.data ?? []).filter((p) => matchesAll(p.name, nameTokens));
  for (const p of policyMatches.slice(0, tokens.length === 0 ? 3 : LIMIT.policies)) {
    const trigger = triggersText(p.triggers);
    entries.push({
      id: `policy:${p.name}`,
      section: "policies",
      label: p.name,
      hint: p.lastRun ? s.palette.policyRun(trigger, runStatusView(p.lastRun.status).label, formatTime(p.lastRun.createdAt)) : s.palette.policyNoRun(trigger),
      run: go(`/automation/policies/${encodeURIComponent(p.name)}`),
    });
  }
  for (const page of PAGES.filter((p) => matchesAll(p.label(), nameTokens))) {
    entries.push({ id: `page:${page.to}`, section: "pages", label: page.label(), run: go(page.to) });
  }

  const current = Math.min(active, Math.max(0, entries.length - 1));
  const groups = groupBySection(entries);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus?.();
  }, []);

  useEffect(() => {
    document.getElementById(`${listId}-${current}`)?.scrollIntoView?.({ block: "nearest" });
  }, [current, listId]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (entries.length === 0) return;
      setActive((e.key === "ArrowDown" ? current + 1 : current - 1 + entries.length) % entries.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      entries[current]?.run();
    } else if (e.key === "Tab") {
      // The search box is the only stop: the list is driven by the arrow keys.
      e.preventDefault();
    }
  }

  return (
    <div
      className="dialog-backdrop palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label={s.palette.title} onKeyDown={onKeyDown}>
        <div className="palette-input">
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label={s.palette.placeholder}
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={entries.length > 0 ? `${listId}-${current}` : undefined}
            aria-autocomplete="list"
            placeholder={s.palette.placeholder}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul id={listId} role="listbox" aria-label={s.palette.results}>
          {groups.map((g) => (
            <li key={g.section} role="presentation">
              <div className="palette-section" role="presentation">
                {s.palette.sections[g.section]}
              </div>
              <ul role="presentation">
                {g.entries.map((entry) => {
                  // The groups keep the order of the entries, so a row's place in the list is its place overall.
                  const i = entries.indexOf(entry);
                  return (
                    <li
                      key={entry.id}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === current}
                      className="palette-option"
                      onMouseMove={() => setActive(i)}
                      onClick={entry.run}
                    >
                      <span className="label">{entry.label}</span>
                      {entry.hint && <span className="hint">{entry.hint}</span>}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
        {entries.length === 0 && <p className="meta palette-empty">{resources.isPending ? s.common.loading : s.palette.empty}</p>}
        <div className="palette-keys meta">{s.palette.keys}</div>
      </div>
    </div>
  );
}
