import type { SVGProps } from "react";

/** A wrench and a screwdriver, crossed: the composer's Tools button (drawn like the lucide icons). */
export function ToolsIcon({ size = 16, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {/* Wrench: jaw top right, handle down to the bottom left. */}
      <path d="M15.6 5.4a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l2.9-2.9a5 5 0 0 1-6.6 6.6l-7.4 7.4a2 2 0 0 1-2.8-2.8l7.4-7.4a5 5 0 0 1 6.6-6.6z" />
      {/* Screwdriver: blade top left, handle bottom right. */}
      <path d="M3 3l8.5 8.5" />
      <path d="M13.2 11.4l7.4 7.4a2 2 0 0 1-1.8 1.8l-7.4-7.4z" />
    </svg>
  );
}
