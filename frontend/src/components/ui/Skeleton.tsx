/** Placeholder rows, each exactly as tall as the rows that will replace them, so a panel that
 * fills in does not move. ``columns`` are the bars' widths (any CSS length), left to right. */
export function SkeletonRows({
  rows,
  columns,
  height = "h-(--row)",
  className = "",
}: {
  rows: number;
  columns: readonly string[];
  height?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      data-testid="skeleton"
      className={`animate-pulse overflow-hidden ${className}`}
    >
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className={`flex shrink-0 items-center justify-between gap-4 px-2.5 ${height}`}
        >
          {columns.map((width, column) => (
            <span key={column} className="h-2 bg-hover" style={{ width }} />
          ))}
        </div>
      ))}
    </div>
  );
}
