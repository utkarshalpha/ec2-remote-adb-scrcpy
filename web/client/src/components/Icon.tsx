// One line-icon family on a 24 px grid: 1.6 px strokes, round caps and joins,
// drawn with currentColor so every icon follows its control's label colour.
const PATHS: Record<string, string> = {
  // remote keys
  back: "M9 7 4.5 11.5 9 16M4.5 11.5H15a4.5 4.5 0 0 1 0 9h-2",
  home: "M4.5 10.5 12 4l7.5 6.5V19a1 1 0 0 1-1 1H15v-5.5H9V20H5.5a1 1 0 0 1-1-1z",
  recents: "M8 4.5h10a1.5 1.5 0 0 1 1.5 1.5v10M4.5 9A1.5 1.5 0 0 1 6 7.5h9A1.5 1.5 0 0 1 16.5 9v9a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18z",
  menu: "M5 7h14M5 12h14M5 17h14",
  power: "M12 3.5v8M7.2 6.6a7 7 0 1 0 9.6 0",
  mute: "M4.5 9.5v5h3.5l4.5 4V5.5L8 9.5zM16 9.5l5 5M21 9.5l-5 5",
  sound: "M4.5 9.5v5h3.5l4.5 4V5.5L8 9.5zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11",
  plus: "M12 5.5v13M5.5 12h13",
  minus: "M5.5 12h13",
  previous: "M6 6v12M18 6.5v11L9.5 12z",
  play: "M5 6.5v11L12.5 12zM16 6.5v11M20 6.5v11",
  next: "M18 6v12M6 6.5v11l8.5-5.5z",
  wake: "M12 3v1.8M12 19.2V21M3 12h1.8M19.2 12H21M5.6 5.6l1.3 1.3M17.1 17.1l1.3 1.3M5.6 18.4l1.3-1.3M17.1 6.9l1.3-1.3M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  sleep: "M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z",
  enter: "M19 5v6a3 3 0 0 1-3 3H6M9.5 10.5 6 14l3.5 3.5",
  screenshot: "M4.5 8.5V6A1.5 1.5 0 0 1 6 4.5h2.5M15.5 4.5H18A1.5 1.5 0 0 1 19.5 6v2.5M19.5 15.5V18a1.5 1.5 0 0 1-1.5 1.5h-2.5M8.5 19.5H6A1.5 1.5 0 0 1 4.5 18v-2.5M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0",
  settings:
    "M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4.4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z",
  up: "M6.5 14.5 12 9l5.5 5.5",
  down: "M6.5 9.5 12 15l5.5-5.5",
  left: "M14.5 6.5 9 12l5.5 5.5",
  right: "M9.5 6.5 15 12l-5.5 5.5",
  // window and view
  fullscreen: "M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15",
  rotate: "M4.5 12a7.5 7.5 0 0 1 13-5.1M19.5 4v4h-4M19.5 12a7.5 7.5 0 0 1-13 5.1M4.5 20v-4h4",
  inspector: "M4.5 6A1.5 1.5 0 0 1 6 4.5h12A1.5 1.5 0 0 1 19.5 6v12a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18zM14.5 4.5v15",
  close: "M7 7l10 10M17 7 7 17",
  refresh: "M19.5 11.5a7.5 7.5 0 1 0-2.2 5.3M19.5 4.5v7h-7",
  play_mirror: "M8 6v12l10-6z",
  stop: "M7 7h10v10H7z",
  // sections
  remote: "M8.5 2.5h7A2.5 2.5 0 0 1 18 5v14a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 6 19V5a2.5 2.5 0 0 1 2.5-2.5zM12 6.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM10 16h.01M14 16h.01M12 18.5h.01",
  apps: "M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z",
  tools: "M14.7 6.3a4 4 0 0 0-5.2 5.2l-5 5a1.8 1.8 0 0 0 2.5 2.5l5-5a4 4 0 0 0 5.2-5.2l-2.4 2.4-2.5-.5-.5-2.5z",
  shield: "M12 3.5 5 6v5.5c0 4.2 3 7.6 7 9 4-1.4 7-4.8 7-9V6zM9 12l2 2 4-4",
  chart: "M4.5 19.5h15M7 16v-4M11 16V8M15 16v-6M19 16V5",
  terminal: "M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM7 10l2.5 2L7 14M12 14.5h4",
  // states and actions
  plug: "M9 3.5v4M15 3.5v4M7 7.5h10v3a5 5 0 0 1-10 0zM12 15.5v5",
  unplug: "M9 3.5v4M15 3.5v4M7 7.5h10v3a5 5 0 0 1-10 0zM12 15.5v5M4 4l16 16",
  check: "M5.5 12.5 10 17l8.5-9.5",
  warning: "M12 4 2.8 19.5h18.4zM12 10v4.5M12 17.2h.01",
  info: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5.5M12 7.8h.01",
  error: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9 9l6 6M15 9l-6 6",
  install: "M12 3.5v10M8 9.5l4 4 4-4M4.5 14v4A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-4",
  download: "M12 4v10.5M7.5 10l4.5 4.5 4.5-4.5M5 19.5h14",
  sparkle: "M12 3.5l1.8 5 5 1.8-5 1.8-1.8 5-1.8-5-5-1.8 5-1.8zM18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z",
  bag: "M5.5 8h13l-1 12h-11zM9 8V6.5a3 3 0 0 1 6 0V8",
  record: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  trash: "M4.5 7h15M9.5 7V5h5v2M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5",
  restart: "M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4v4h4",
  hand: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9.5 9.5v5M14.5 9.5v5",
  doc: "M7 3.5h7l4.5 4.5v12.5H7zM14 3.5V8h4.5M9.5 12.5h6M9.5 16h6",
  key: "M14.5 3.5a6 6 0 0 0-5.7 7.9L3.5 16.7v3.8h3.8v-2h2v-2h2l1.7-1.7a6 6 0 1 0 1.5-11.3zM16.5 7.5h.01",
  copy: "M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9",
  tv: "M4 5.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1zM8.5 20.5h7",
  signout: "M14 4.5h4.5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H14M10 8l-4 4 4 4M6 12h9.5",
  chevron: "M8 10l4 4 4-4",
  keyboard: "M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5zM6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8",
  more: "M4 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0zM10.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0zM17 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0z",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  slider:"M4.5 7h9M17.5 7h2M4.5 17h2M10.5 17h9M15.5 5v4M8.5 15v4",
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      className="glyph"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}

/** The small spinning activity indicator macOS puts beside a control. */
export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg className="spinner" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.6" />
      <path d="M12 3a9 9 0 0 1 9 9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
