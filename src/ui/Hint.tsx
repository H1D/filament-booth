import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";

/** The same text is a control's accessible description and its on-demand help.
 * A native popover escapes the scrolling rail, handles Escape and outside taps.
 * Position by hand for embedded webviews without CSS anchor positioning. */
export function Hint({ id, label, text }: { id?: string; label: string; text?: string }) {
  const generated = useId();
  const tipId = id ?? generated;
  const tip = useRef<HTMLSpanElement>(null);
  const pinned = useRef(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = tip.current;
    if (!open || !el) return;
    const dismiss = () => { el.hidePopover(); };
    window.addEventListener("resize", dismiss);
    const rail = el.closest(".rail");
    rail?.addEventListener("scroll", dismiss);
    return () => {
      window.removeEventListener("resize", dismiss);
      rail?.removeEventListener("scroll", dismiss);
    };
  }, [open]);
  if (text === undefined) return null;

  const show = (button: HTMLButtonElement) => {
    const el = tip.current;
    if (!el || el.matches(":popover-open")) return;
    el.showPopover();
    const rect = button.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - el.offsetWidth - 8);
    const top = rect.bottom + el.offsetHeight + 8 <= window.innerHeight ? rect.bottom : rect.top - el.offsetHeight;
    el.style.left = `${Math.max(8, left)}px`;
    el.style.top = `${Math.max(8, top)}px`;
  };
  return (
    <span className="help" onPointerLeave={() => { if (!pinned.current) tip.current?.hidePopover(); }}>
      <button type="button" className="help-button" aria-label={`Help for ${label}`} aria-describedby={tipId}
        popoverTarget={tipId}
        onPointerEnter={(e) => { if (e.pointerType === "mouse") show(e.currentTarget); }}
        onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget); }}
        onBlur={() => { tip.current?.hidePopover(); }}
        onClick={(e) => {
          e.preventDefault();
          if (pinned.current) tip.current?.hidePopover();
          else { show(e.currentTarget); pinned.current = true; }
        }}>
        <Icon name="info" />
      </button>
      <span className="hint help-tip" ref={tip} id={tipId} role="tooltip" popover="auto"
        onToggle={(e) => { setOpen(e.newState === "open"); }}
        onBeforeToggle={(e) => { if (e.newState === "closed") pinned.current = false; }}>
        {text}
      </span>
    </span>
  );
}
