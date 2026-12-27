import type { SVGAttributes } from 'react';

// Two the design system doesn't have, on its 16×16 grid with the same stroke as its own.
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
