import type { SVGProps } from "react";

/** UpFork's first-party fork-and-arrow mark. It inherits the surrounding text color. */
export function UpForkMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M7 6.5v5.5a7 7 0 0 0 14 0V4M17 8l4-4 4 4M14 19v9"
        fill="none"
        stroke="currentColor"
        strokeWidth={3.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
