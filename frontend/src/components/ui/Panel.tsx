import type { ReactNode } from "react";

/** A titled region of the terminal: a thin header strip over a body that scrolls on its own.
 * Panels sit 1 px apart; the ring drawn around each fills that gap as a rule. */
export function Panel({
  title,
  actions,
  children,
  className = "",
  headerClassName = "",
  bodyClassName = "",
  scrollLabel,
  testId,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
  /** Names the body and makes it focusable: for content that scrolls but holds nothing the
   * keyboard could otherwise land on. */
  scrollLabel?: string;
  testId?: string;
}) {
  return (
    <section
      className={`@container flex min-h-0 min-w-0 flex-col bg-panel shadow-[0_0_0_1px_var(--color-line)] ${className}`}
      data-testid={testId}
      aria-label={typeof title === "string" ? title : undefined}
    >
      <header
        className={`flex h-8 shrink-0 items-center justify-between gap-2 border-b border-line px-2.5 touch:min-h-12 ${headerClassName}`}
      >
        {typeof title === "string" ? <h2 className="panel-title truncate">{title}</h2> : title}
        {actions !== undefined && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </header>
      <div
        // Where the page can scroll (a short phone), a swipe the panel cannot use goes on to it.
        className={`min-h-0 flex-1 overflow-auto lg:overscroll-contain ${bodyClassName}`}
        {...(scrollLabel !== undefined && {
          tabIndex: 0,
          role: "region",
          "aria-label": scrollLabel,
        })}
      >
        {children}
      </div>
    </section>
  );
}

/** Placeholder text for a panel with nothing to show yet. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full min-h-16 items-center justify-center px-3 text-center text-muted">
      {children}
    </div>
  );
}
