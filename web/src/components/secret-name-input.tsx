import { useId } from "react";
import { Link } from "react-router";
import { s } from "../strings";

/**
 * A text field for the name of a secret: it suggests the names that exist
 * and still takes any text, since a name may also be an expression. The link
 * opens the page that creates a secret in a new tab, so the document being
 * edited stays as it is.
 */
export function SecretNameInput({
  id,
  value,
  names,
  onChange,
  mono,
  link = true,
}: {
  id: string;
  value: string;
  names: readonly string[];
  onChange: (value: string) => void;
  mono?: boolean;
  link?: boolean;
}) {
  const listId = `${useId()}-secrets`;
  return (
    <>
      <input
        id={id}
        type="text"
        list={listId}
        autoComplete="off"
        spellCheck={false}
        value={value}
        className={mono ? "input-mono" : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      {link && (
        <Link className="secret-link" to="/settings/api?secret=new" target="_blank" rel="noreferrer" title={s.settings.secrets.createLinkTitle}>
          {s.settings.secrets.createLink}
        </Link>
      )}
    </>
  );
}
