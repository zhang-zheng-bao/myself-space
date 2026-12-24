const pen = {
  viewBox: "0 0 48 48",
  width: 44,
  height: 44,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.3,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export function WorksIcon() {
  return (
    <svg {...pen}>
      <path d="M6 32 3.5 13Q3 10 6 9.6L32 5q3-.5 3.5 2.5l.4 2" />
      <path d="M10 15Q24 13 41 14q3 0 2.5 4L42 38q0 3-4 2.5L12 39q-3 0-3-3Z" />
      <path d="M21 21q5 2 12 6-6 4-12.5 6.5Z" fill="currentColor" strokeWidth="1.5" />
      <path d="m12 33 3-3m-3 7 5-5m-1 5 2-2M8 12l15-3" strokeWidth="1.3" opacity=".65" />
    </svg>
  );
}

export function ViewsIcon() {
  return (
    <svg {...pen}>
      <path d="M3 29Q22 6 45 27 25 51 3 29Z" />
      <path d="M31 24c4 11-11 17-15 7-2-5 2-12 8-11" />
      <path d="M26 26q-3 2 0 4c-2 4-7 0-5-3q2-3 5-1Z" fill="currentColor" strokeWidth="1.3" />
      <path d="m8 17 10-7 7 3L39 4m-9 1 9-1-.8 8" strokeWidth="2.6" />
      <path d="M9 36q7 6 15 6m9-3 5-3" strokeWidth="1.4" opacity=".65" />
    </svg>
  );
}

export function AiSkillsIcon() {
  return (
    <svg {...pen}>
      <path d="M10 12Q10 10 13 10L35 9q3 0 3 3l.5 23q0 3-3 3L13 39q-3 0-3-3Z" />
      <path d="M16 10 15 4m9 5.5V2.8M32 9l1-5M16 39v5m8-5.5.5 7M32 38l1 6M10 16l-6 .5M10 24l-7 1m7 7H5m33-16 6-1m-6 9 7-.5M39 32h5" />
      <path d="M15 31q2-8 5-14l5 14m-8-5 6-.5M28 17l5-.5M30.5 17 31 30m-3 .5 6-.5" strokeWidth="2.6" />
      <path d="m13 35 14-.5m3 0 5-.5" strokeWidth="1.4" opacity=".6" />
    </svg>
  );
}
