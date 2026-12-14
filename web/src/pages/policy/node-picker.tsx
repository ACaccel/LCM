import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { NodeType } from "../../api/types";
import { localizeNodeType } from "../../lib/node-docs";
import { categoryColor, groupNodeTypes } from "../../policy/schema";
import { s } from "../../strings";

/**
 * "+ Add node": a search box over the server's node types, so the library
 * does not take a column of the editor. Choosing a type adds it to the
 * policy; the type list comes from the server's schemas, the descriptions from the
 * console dictionary (the server's text when a type is missing there).
 */
export function NodePicker({ types, onAdd }: { types: readonly NodeType[]; onAdd: (type: string) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const localized = useMemo(() => types.map((t) => localizeNodeType(t)), [types]);
  const options = useMemo(() => groupNodeTypes(localized, search).flatMap((g) => g.types), [localized, search]);
  const current = Math.min(active, Math.max(0, options.length - 1));

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function close() {
    setOpen(false);
    setSearch("");
    setActive(0);
  }

  function choose(type: NodeType | undefined) {
    if (!type) return;
    close();
    onAdd(type.type);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (options.length === 0) return;
      setActive((e.key === "ArrowDown" ? current + 1 : current - 1 + options.length) % options.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(options[current]);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      close();
      button.current?.focus();
    }
  }

  return (
    <div className="node-picker" ref={root}>
      <button ref={button} type="button" className="btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        {s.editor.addNode}
      </button>
      {open && (
        <div className="node-picker-pop panel">
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label={s.editor.searchNodes}
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={options.length > 0 ? `${listId}-${current}` : undefined}
            aria-autocomplete="list"
            placeholder={s.editor.searchNodes}
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <ul id={listId} role="listbox" aria-label={s.editor.palette}>
            {options.map((t, i) => (
              <li
                key={t.type}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                className="item"
                style={{ ["--cat" as string]: categoryColor(t.category) }}
                title={t.description}
                // Keep focus in the search box so the click does not blur it first.
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => choose(t)}
              >
                <span className="name">{t.type}</span>
                {t.description && <span className="desc">{t.description}</span>}
              </li>
            ))}
          </ul>
          {options.length === 0 && <p className="meta">{s.editor.noNodeMatch}</p>}
        </div>
      )}
    </div>
  );
}
