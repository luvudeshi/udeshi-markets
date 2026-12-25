/** Steps away from the middle, as in a book: the quantity on offer grows with the distance. */
const BIDS = [6, 11, 15, 24, 30, 41, 47, 60, 66, 78, 92, 100];
const ASKS = [5, 9, 18, 22, 33, 38, 52, 57, 70, 75, 88, 97];
const WIDTH = 420;
const HEIGHT = 180;
const STEP = 17;
const FLOOR = HEIGHT - 1;

function side(depths: readonly number[], direction: 1 | -1): string {
  const start = WIDTH / 2 + direction * 4;
  const steps = depths.map((depth) => `V${FLOOR - depth * 1.6}h${direction * STEP}`);
  return `M${start} ${FLOOR}${steps.join("")}`;
}

/** The shape every market here has, buyers on the left and sellers on the right. A drawing, not
 * data: it carries no figures. */
export function DepthArt({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      aria-hidden="true"
      className={`w-full ${className}`}
      fill="none"
    >
      {(
        [
          [BIDS, -1, "var(--color-bid)", "var(--color-bid-soft)"],
          [ASKS, 1, "var(--color-ask)", "var(--color-ask-soft)"],
        ] as const
      ).map(([depths, direction, line, fill]) => (
        <g key={direction} className="animate-grow origin-bottom">
          <path d={`${side(depths, direction)}V${FLOOR}Z`} fill={fill} />
          <path d={side(depths, direction)} stroke={line} strokeWidth="1.5" />
        </g>
      ))}
      <path
        d={`M${WIDTH / 2} 8V${FLOOR}`}
        stroke="var(--color-accent)"
        strokeDasharray="2 4"
        strokeWidth="1"
      />
      <path d={`M0 ${FLOOR + 0.5}H${WIDTH}`} stroke="var(--color-line-strong)" />
    </svg>
  );
}
