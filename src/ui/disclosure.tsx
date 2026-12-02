/**
 * disclosure.tsx: a collapsible block with a header row. The header is the
 * toggle button first, then any quick controls for the block (a Reset, a
 * light's watts and switch), then the body below. Unlike <details>, whose
 * summary can hold no controls, this keeps Tab in reading order: the name,
 * then what sits to its right, then the body.
 */
import { useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { revealOpened } from "./reveal";

export function Disclosure({ className, open: wanted = false, heading, head, tools, below, children, bodyClassName, attrs, describedBy }: {
  className: string;
  /** Open at first, and opened again whenever this turns true (an Agent link reveals its section). */
  open?: boolean;
  /** Wraps the toggle in a heading of the rail's outline. */
  heading?: "h2";
  /** What the toggle shows after its chevron. */
  head: ReactNode;
  /** Controls to the right of the toggle, outside it. */
  tools?: ReactNode;
  /** A line under the header row, outside the toggle, shown open or closed: a note about a quick control. */
  below?: ReactNode;
  children: ReactNode;
  bodyClassName: string;
  attrs?: Readonly<Record<`data-${string}`, string | boolean | undefined>>;
  /** A description for the toggle, such as what a term in its name means. */
  describedBy?: string;
}) {
  const [open, setOpen] = useState(wanted);
  // When `open` turns true later (a pairing link asks for the Agent section), the block opens; it never closes on its own.
  const [was, setWas] = useState(wanted);
  if (wanted !== was) {
    setWas(wanted);
    if (wanted) setOpen(true);
  }
  const id = useId();
  const box = useRef<HTMLDivElement>(null);

  const toggle = (
    <button type="button" className="disclosure-toggle" aria-expanded={open} aria-controls={id} aria-describedby={describedBy}
      onClick={() => {
        const next = !open;
        setOpen(next);
        // A click that opens a block near the foot of the rail scrolls it into view.
        if (next) requestAnimationFrame(() => { if (box.current !== null) revealOpened(box.current); });
      }}>
      <Icon name="chevron" />{head}
    </button>
  );

  return (
    <div ref={box} className={className} data-open={open || undefined} {...attrs}>
      <div className="disclosure-head">
        {heading === "h2" ? <h2>{toggle}</h2> : toggle}
        {tools}
      </div>
      {below}
      <div id={id} className={bodyClassName} hidden={!open}>{children}</div>
    </div>
  );
}
