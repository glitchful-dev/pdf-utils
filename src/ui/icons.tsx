import type { SVGAttributes } from 'react';

// Ones the design system doesn't have, on its 16×16 grid with the same stroke as its own.
const svg = {
  className: 'ds-icon',
  viewBox: '0 0 16 16',
  width: 14,
  height: 14,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} satisfies SVGAttributes<SVGSVGElement>;

export const RotateRightIcon = () => (
  <svg {...svg}>
    <path d="M12.75 8a4.75 4.75 0 1 1-1.5-3.45L13 6.25M13 3v3.25H9.75" />
  </svg>
);

export const UndoIcon = () => (
  <svg {...svg}>
    <path d="M5.5 3L2.75 5.75 5.5 8.5M3 5.75h6.25a3.5 3.5 0 0 1 0 7H6" />
  </svg>
);

export const RotateLeftIcon = () => (
  <svg {...svg}>
    <path d="M3.25 8a4.75 4.75 0 1 0 1.5-3.45L3 6.25M3 3v3.25h3.25" />
  </svg>
);

export const CameraIcon = () => (
  <svg {...svg}>
    <path d="M5.5 4l1-1.5h3l1 1.5h2A1.25 1.25 0 0 1 13.75 5.25v6.5A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25v-6.5A1.25 1.25 0 0 1 3.5 4z" />
    <circle cx="8" cy="8.25" r="2.25" />
  </svg>
);

export const LightIcon = () => (
  <svg {...svg}>
    <path d="M9 1.75L3.75 9H8l-1 5.25L12.25 7H8z" />
  </svg>
);

export const CornersIcon = () => (
  <svg {...svg}>
    <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
  </svg>
);

/** The square with an arrow out of its top that phones use. */
export const ShareIcon = () => (
  <svg {...svg}>
    <path d="M8 9.5V1.75M5.25 4.25L8 1.5l2.75 2.75M5 6.75H3.5v7h9v-7H11" />
  </svg>
);
