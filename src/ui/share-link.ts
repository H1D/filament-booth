import { useState } from "react";
import { encodeShareUrl } from "../share";
import { describeError, useHost } from "./hooks";

/** Copies a link that carries every setting and names the part. `copied` is true for a moment after. */
export function useShareLink(): { copy: () => Promise<void>; copied: boolean } {
  const { booth, ui } = useHost();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      const base = `${location.origin}${location.pathname}`;
      const url = await encodeShareUrl(base, booth.doc, booth.partMeta);
      history.replaceState(null, "", new URL(url).hash);
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => { setCopied(false); }, 1800);
      ui.setNotice(null);
      ui.toast("Link copied. It holds every setting; whoever opens it drops in the same model file.", { undo: false });
    } catch (e) {
      ui.setNotice(`Could not copy the share link. ${describeError(e)}`);
    }
  };
  return { copy, copied };
}
