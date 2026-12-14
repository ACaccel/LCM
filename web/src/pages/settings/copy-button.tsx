import { useToast } from "../../components/toast";
import { s } from "../../strings";

/**
 * Copies a text to the clipboard and says so in a toast. The browser may
 * refuse (an insecure origin, a denied permission); that is said too, so the
 * operator knows to select the text by hand.
 */
export function CopyButton({ text, label = s.common.copy, small }: { text: string; label?: string; small?: boolean }) {
  const toast = useToast();
  function copy() {
    const write = navigator.clipboard?.writeText(text);
    if (!write) return toast.error(s.settings.copyFailed);
    write.then(
      () => toast.success(s.common.copied),
      () => toast.error(s.settings.copyFailed),
    );
  }
  return (
    <button type="button" className={`btn${small ? " small" : ""}`} onClick={copy}>
      {label}
    </button>
  );
}
