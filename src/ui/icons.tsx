/**
 * icons.tsx: the drawn icons, one stroke weight on a 16 px grid. They are
 * decorative: the button or label next to them carries the name.
 */
import type { ReactNode } from "react";

const PATHS = {
  info: (
    <>
      <circle cx="8" cy="8" r="6.35" strokeWidth="1.3" />
      <circle cx="8" cy="5" r="1" stroke="none" fill="currentColor" />
      <path d="M8 7.7V11" strokeWidth="1.6" />
    </>
  ),
  look: <><path d="M8 1.6a6.4 6.4 0 1 0 0 12.8c1.8 0 2.2-1.3 1.5-2.4s0-2.2 1.1-2.2h1.1c4.7 0 3-8.2-3.7-8.2Z" />
    <path strokeWidth="2" d="M4.6 8.6h.01M6 5.4h.01M9.6 4.9h.01M12 7h.01" /></>,
  photo: <><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><circle cx="5.5" cy="6" r="1.1" /><path d="m3 13 3.1-3.1 1.7 1.5 3.4-4L14.5 11" /></>,
  filament: <><circle cx="7.5" cy="7.5" r="5.8" /><circle cx="7.5" cy="7.5" r="2" /><path d="M7.5 13.3h7M4 7.5A3.5 3.5 0 0 1 7.5 4" /></>,
  lights: <><circle cx="8" cy="8" r="3" /><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1m8 8 1 1M3 13l1-1m8-8 1-1" /></>,
  world: <><circle cx="8" cy="8" r="6.3" /><ellipse cx="8" cy="8" rx="2.7" ry="6.3" /><path d="M2 8h12" /></>,
  props: <><path d="m8 1.5 6 3.3v6.4l-6 3.3-6-3.3V4.8Z" /><path d="m2 4.8 6 3.4 6-3.4M8 8.2v6" /></>,
  part: <path d="m8 1.5 6.5 3.3L8 8 1.5 4.8ZM1.5 8 8 11.3 14.5 8m-13 3.2L8 14.5l6.5-3.3" />,
  setup: <path d="M2 4h3m3 0h6M2 8h7m3 0h2M2 12h1m3 0h8M6.5 2.5v3M10.5 6.5v3M4.5 10.5v3" />,
  agent: <><rect x="2" y="4.5" width="12" height="9" rx="2.5" /><path d="M8 4.5v-3M5.5 8v1.5m5-1.5v1.5M1 8v2m14-2v2" /></>,
  chevron: <path d="M6 3.5 10.5 8 6 12.5" />,
  back: <path d="M10 3.5 5.5 8l4.5 4.5" />,
  check: <path d="M3 8.5 6.5 12 13 4.5" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
      <path d="M10.5 3.5v-.5a.5.5 0 0 0-.5-.5H3a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h.5" />
    </>
  ),
  open: <path d="M2.5 5.5V12a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V6.5a1 1 0 0 0-1-1H8L6.5 3.5h-3a1 1 0 0 0-1 1v1Z" />,
  camera: (
    <>
      <path d="M2 5.5h2.2l1.1-1.7h5.4l1.1 1.7H14a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-.5.5H2a.5.5 0 0 1-.5-.5V6A.5.5 0 0 1 2 5.5Z" />
      <circle cx="8" cy="9" r="2.4" />
    </>
  ),
  reset: (
    <>
      <path d="M3 8a5 5 0 1 0 1.6-3.7" />
      <path d="M3 2.5v3h3" />
    </>
  ),
  plus: <path d="M8 3v10M3 8h10" />,
  remove: <path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  focus: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
    </>
  ),
  save: <path d="M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 12.5h10" />,
  upload: <path d="M8 10.5V3M4.8 6 8 2.8 11.2 6M3 12.5h10" />,
  link: (
    <>
      <path d="M6.8 9.2 9.2 6.8" />
      <path d="M9 4.5 10.4 3.1a2.4 2.4 0 1 1 3.4 3.4L12.4 7.9" />
      <path d="M7 11.5 5.6 12.9a2.4 2.4 0 1 1-3.4-3.4L3.6 8.1" />
    </>
  ),
  undo: (
    <>
      <path d="M5.5 3.5 2.5 6.5l3 3" />
      <path d="M2.5 6.5h7a4 4 0 0 1 0 8H7" />
    </>
  ),
  redo: (
    <>
      <path d="m10.5 3.5 3 3-3 3" />
      <path d="M13.5 6.5h-7a4 4 0 0 0 0 8H9" />
    </>
  ),
  share: (
    <>
      <circle cx="4" cy="8" r="1.8" />
      <circle cx="12" cy="3.8" r="1.8" />
      <circle cx="12" cy="12.2" r="1.8" />
      <path d="m5.6 7.1 4.8-2.4M5.6 8.9l4.8 2.4" />
    </>
  ),
  turnLeft: (
    <>
      <ellipse cx="8" cy="11" rx="5.5" ry="2" />
      <path d="M8 9V3.5M5.5 5.5 3 8M3 8h3.2" />
    </>
  ),
  turnRight: (
    <>
      <ellipse cx="8" cy="11" rx="5.5" ry="2" />
      <path d="M8 9V3.5M10.5 5.5 13 8M13 8H9.8" />
    </>
  ),
  frame: (
    <>
      <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
      <rect x="6" y="6" width="4" height="4" rx=".5" />
    </>
  ),
  sample: (
    <>
      <path d="M5 13.5h6M6 13.5l.6-8h2.8l.6 8" />
      <path d="M6.6 9.5h2.8M6.4 11.5h3.2M6.8 7.5h2.4" />
      <path d="M7 5.5 8 2.5l1 3" />
    </>
  ),
  rotate: (
    <>
      <rect x="3" y="2.5" width="6.5" height="9" rx=".8" />
      <path d="M12 6.5v5.5H6.5" />
    </>
  ),
} as const satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}

/** The booth's mark: a six-blade aperture. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3 16.5 11M20.2 7.5 11.2 8.6M20.2 16.5 12.7 11.6M12 21 7.5 13M3.8 16.5 12.8 15.4M3.8 7.5 11.3 12.4" />
    </svg>
  );
}
