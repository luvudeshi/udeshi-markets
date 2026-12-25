"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export const NAV = [
  { href: "/", label: "Terminal" },
  { href: "/experiments", label: "Experiments" },
] as const;

function Mark() {
  // Two offset bars: a bid under an ask.
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
      <rect x="1" y="3" width="9" height="3.5" fill="var(--color-ask)" />
      <rect x="6" y="9.5" width="9" height="3.5" fill="var(--color-bid)" />
    </svg>
  );
}

/** The bar across the top of every page: brand, navigation, then the page's own controls. On a
 * phone, a page with controls carries the navigation in its menu instead. */
export function TopBar({ children }: { children?: ReactNode }) {
  const pathname = usePathname();
  const controls = children !== undefined;
  return (
    <header className="relative flex h-11 shrink-0 items-center gap-4 border-b border-line bg-panel px-3 touch:h-13 max-md:gap-2 max-md:pr-0.5">
      <Link href="/" className="flex h-full items-center gap-2 touch:min-w-11">
        <Mark />
        <span
          className={`text-figure tracking-[0.02em] whitespace-nowrap ${
            controls ? "max-xl:landed:sr-only" : "max-sm:sr-only"
          }`}
        >
          <span className="font-medium">Udeshi</span> <span className="text-muted">Markets</span>
        </span>
      </Link>
      <nav
        className={`flex h-full items-stretch gap-1 ${controls ? "max-md:hidden" : ""}`}
        aria-label="Main"
      >
        {NAV.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`panel-title flex items-center px-2 transition-colors ${
                active ? "text-text" : "text-muted hover:text-text"
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      {controls && (
        <div className="flex h-full min-w-0 flex-1 items-center gap-3 md:landed:border-l md:border-line md:pl-3.5">
          {children}
        </div>
      )}
    </header>
  );
}
