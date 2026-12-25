/** Where a tour's card goes: beside the panel it is about, never over it if that can be. */

export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  left: number;
  top: number;
}
export interface Placed {
  spot: Box;
  card: { left: number; top: number };
}

const GAP = 12;

const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(value, most));

export function place(panel: Box, card: Size, screen: Size): Placed {
  const right = panel.left + panel.width;
  const bottom = panel.top + panel.height;
  const most = { left: screen.width - card.width - GAP, top: screen.height - card.height - GAP };
  const beside = clamp(panel.top + GAP, GAP, most.top);
  const along = clamp(panel.left + GAP, GAP, most.left);
  const candidates = [
    { fits: right + GAP <= most.left, left: right + GAP, top: beside },
    {
      fits: panel.left - GAP - card.width >= GAP,
      left: panel.left - GAP - card.width,
      top: beside,
    },
    { fits: bottom + GAP <= most.top, left: along, top: bottom + GAP },
    { fits: panel.top - GAP - card.height >= GAP, left: along, top: panel.top - GAP - card.height },
  ];
  // With no room beside it: over the end of the screen the panel's middle is further from.
  const low = panel.top + panel.height / 2 > screen.height / 2;
  const { left, top } = candidates.find((candidate) => candidate.fits) ?? {
    left: along,
    top: low ? GAP : most.top,
  };
  return { spot: { ...panel }, card: { left, top } };
}
