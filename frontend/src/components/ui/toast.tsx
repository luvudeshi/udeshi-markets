"use client";

import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastInput {
  title: string;
  tone: ToastTone;
  /** A line, or several, under the title. */
  detail?: string | readonly string[];
}

interface ToastItem extends ToastInput {
  id: number;
}

/** Toasts on screen at once: a new one pushes the oldest out. */
export const TOASTS_KEPT = 3;
const SHOWN_MS: Record<ToastTone, number> = {
  info: 4_000,
  success: 4_000,
  warning: 6_000,
  error: 8_000,
};

const LOOK: Record<ToastTone, { edge: string; title: string }> = {
  info: { edge: "border-l-info", title: "text-text" },
  success: { edge: "border-l-bid", title: "text-text" },
  warning: { edge: "border-l-accent", title: "text-text" },
  error: { edge: "border-l-ask", title: "text-ask" },
};

export const useToasts = create<{ items: ToastItem[] }>()(() => ({ items: [] }));

let nextId = 1;

/** Shows a short message over the page, from anywhere. Returns its id. */
export function toast(input: ToastInput): number {
  const item: ToastItem = { ...input, id: nextId++ };
  useToasts.setState(({ items }) => ({ items: [...items, item].slice(-TOASTS_KEPT) }));
  return item.id;
}

export function dismissToast(id: number): void {
  useToasts.setState(({ items }) => ({ items: items.filter((item) => item.id !== id) }));
}

function ToastCard({ item }: { item: ToastItem }) {
  // Reading it (the pointer over it, or focus inside) keeps it.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => dismissToast(item.id), SHOWN_MS[item.tone]);
    return () => clearTimeout(timer);
  }, [held, item]);
  const lines = item.detail === undefined ? [] : [item.detail].flat();
  return (
    <div
      // The others are announced by the region around them, when the reader pauses.
      role={item.tone === "error" ? "alert" : undefined}
      data-testid="toast"
      data-tone={item.tone}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className={`animate-enter pointer-events-auto flex items-start gap-2 border border-l-2 border-line-strong bg-raised py-2 pr-1 pl-3 shadow-[0_8px_24px_rgb(0_0_0/0.5)] ${LOOK[item.tone].edge}`}
    >
      <div className="min-w-0 flex-1 py-0.5">
        <p className={`font-medium ${LOOK[item.tone].title}`}>{item.title}</p>
        {lines.map((line, index) => (
          <p key={index} className="mt-0.5 break-words text-muted">
            {line}
          </p>
        ))}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => dismissToast(item.id)}
        className="flex size-6 shrink-0 items-center justify-center text-muted hover:text-text touch:size-11"
      >
        ✕
      </button>
    </div>
  );
}

/** Where toasts appear: under the top bar, on the right, or in the middle on a screen with three
 * columns, clear of the order book. Mounted once, in the root layout. It is
 * a popover, because the menu and the dialogs are drawn above everything that is not, and it is
 * always there, because a screen reader announces what is added to a region it knows. */
export function Toaster() {
  const items = useToasts((state) => state.items);
  const newest = items.at(-1)?.id;
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Shown again for each new toast, which puts it above whatever was opened since.
    const element = region.current;
    if (element?.matches(":popover-open")) element.hidePopover();
    element?.showPopover();
  }, [newest]);
  return (
    <div
      ref={region}
      popover="manual"
      aria-live="polite"
      className="pointer-events-none fixed inset-auto top-14 right-3 m-0 w-96 max-w-[calc(100vw-24px)] lg:inset-x-0 lg:mx-auto flex-col gap-1.5 overflow-visible border-0 bg-transparent p-0 text-text open:flex"
    >
      {items.map((item) => (
        <ToastCard key={item.id} item={item} />
      ))}
    </div>
  );
}
