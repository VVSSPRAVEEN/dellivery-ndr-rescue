export type IconName =
  | "box"
  | "chat"
  | "gauge"
  | "list"
  | "refresh"
  | "shield"
  | "truck"
  | "send"
  | "chevron"
  | "alert"
  | "check"
  | "close"
  | "search"
  | "logout"
  | "sliders"
  | "pin"
  | "clock"
  | "users"
  | "rupee"
  | "spark"
  | "arrow"
  | "copy"
  | "phone";

const PATHS: Readonly<Record<IconName, readonly string[]>> = {
  box: [
    "M21 8.5 12 3 3 8.5v7L12 21l9-5.5v-7Z",
    "M3 8.5 12 14l9-5.5",
    "M12 14v7",
  ],
  chat: [
    "M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.7-5A8.5 8.5 0 1 1 21 12Z",
    "M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01",
  ],
  gauge: ["M4 19a9 9 0 1 1 16 0", "M12 13l4-4", "M12 13a1.5 1.5 0 1 0 .01 0"],
  list: ["M8 6h13M8 12h13M8 18h13", "M3.5 6h.01M3.5 12h.01M3.5 18h.01"],
  refresh: ["M20 7v5h-5", "M4 17v-5h5", "M6.1 8.2A7 7 0 0 1 18.7 9", "M17.9 15.8A7 7 0 0 1 5.3 15"],
  shield: ["M12 3 5 6v5c0 4.4 2.9 8.2 7 10 4.1-1.8 7-5.6 7-10V6l-7-3Z", "m9 12 2 2 4-4"],
  truck: [
    "M3 6h11v10H3zM14 9h4l3 3v4h-7z",
    "M7 19a1.8 1.8 0 1 0 .01 0M18 19a1.8 1.8 0 1 0 .01 0",
  ],
  send: ["m22 2-7 20-4-9-9-4 20-7Z", "M22 2 11 13"],
  chevron: ["m9 6 6 6-6 6"],
  alert: ["M12 3 2.5 20h19L12 3Z", "M12 9v5M12 17h.01"],
  check: ["m5 12 4.5 4.5L19 7"],
  close: ["M6 6l12 12M18 6 6 18"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "m21 21-4.3-4.3"],
  logout: ["M10 4H5v16h5", "M14 8l4 4-4 4M8 12h10"],
  sliders: ["M4 6h10M18 6h2M4 12h2M10 12h10M4 18h7M15 18h5", "M16 4v4M8 10v4M13 16v4"],
  pin: ["M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11Z", "M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 7v5l3 2"],
  users: ["M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z", "M22 20v-2a4 4 0 0 0-3-3.9", "M16 3.1a4 4 0 0 1 0 7.8"],
  rupee: ["M7 4h10M7 8h10M15 4c0 5-3.5 7-8 7l8 9"],
  spark: ["m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z", "M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"],
  arrow: ["M7 17 17 7M9 7h8v8"],
  copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
  phone: ["M5 3h4l2 5-3 2a13 13 0 0 0 6 6l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2Z"],
};

export function Icon({
  name,
  size = 18,
  className,
}: {
  readonly name: IconName;
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export function BrandMark({
  inverse = false,
  compact = false,
}: {
  readonly inverse?: boolean;
  readonly compact?: boolean;
}) {
  return (
    <span className={`brand-mark${inverse ? " brand-mark--inverse" : ""}`}>
      <span className="brand-mark__glyph" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="34" height="34" fill="none">
          <rect width="64" height="64" rx="17" fill={inverse ? "#f6f1e7" : "#173b34"} />
          <path
            d="M14 25 32 15l18 10v18L32 53 14 43Z"
            stroke={inverse ? "#173b34" : "#f6f1e7"}
            strokeWidth="4"
            strokeLinejoin="round"
          />
          <path
            d="M14 25 32 35l18-10M32 35v18"
            stroke="#e07a57"
            strokeWidth="4"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      {compact ? null : (
        <span className="brand-mark__text">
          <span className="brand-mark__name">Dellivery</span>
          <span className="brand-mark__tag">NDR Rescue</span>
        </span>
      )}
    </span>
  );
}
