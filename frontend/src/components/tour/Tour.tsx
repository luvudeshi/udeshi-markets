"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useView } from "@/components/shell/view-store";
import { Button } from "@/components/ui/controls";
import { useOwned } from "@/lib/ownership";
import { useWatching } from "@/lib/role";
import { useTerminal } from "@/lib/stream/store";

import { place, type Box, type Placed } from "./placement";
import { STEPS, type Step } from "./steps";
import { useTour } from "./tour-store";

/** The market has had this long to make its own impression, and nobody is in the middle of
 * something. */
const OFFER_AFTER_MS = 6_000;

/** The panel a step is about: the innermost section, as a chart sits inside its own. */
function panelOf(step: Step): Element | null {
  const element = document.querySelector(`[data-testid=${step.panel}]`);
  return element?.closest("section") ?? element;
}

function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}

/**
 * Five short cards, each beside the panel it is about. It is offered once, quietly, to someone
 * who opened a market or watches one, and can be taken from the menu at any time. The page
 * stays usable under it. ``ready``: the panels are in view.
 */
export function Tour({ ready }: { ready: boolean }) {
  const step = useTour((state) => state.step);
  const offering = useTour((state) => state.offering);
  const watching = useWatching();
  const mine = useOwned((state) => state.markets);
  const id = useTerminal((state) => state.simulationId);
  const live = useTerminal(
    (state) => state.connection === "live" && state.status?.state === "running",
  );
  const own = watching || mine.some((market) => market.id === id);
  const invite = ready && live && own;

  useEffect(() => {
    if (!invite) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (useTour.getState().step === null) useTour.getState().offer();
      }, OFFER_AFTER_MS);
    };
    wait();
    window.addEventListener("pointerdown", wait, true);
    window.addEventListener("keydown", wait, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", wait, true);
      window.removeEventListener("keydown", wait, true);
    };
  }, [invite]);

  if (!ready) return null;
  const current = step === null ? undefined : STEPS[step];
  if (step !== null && current !== undefined) {
    return <StepCard index={step} step={current} watching={watching} />;
  }
  return offering && invite ? <Offer /> : null;
}

function Offer() {
  const { begin, decline } = useTour.getState();
  return (
    <aside
      aria-label="Tour"
      data-testid="tour-offer"
      className="animate-rise fixed inset-x-3 bottom-3 z-30 mx-auto flex w-fit items-center gap-3 border border-l-2 border-line-strong border-l-accent bg-raised py-2 pr-1.5 pl-3 shadow-[0_8px_24px_rgb(0_0_0/0.5)] max-md:w-auto"
    >
      <p className="max-md:flex-1">
        <span className="font-medium">New here?</span>{" "}
        <span className="text-muted">Five things to look at.</span>
      </p>
      <Button data-testid="tour-begin" onClick={begin}>
        Show me
      </Button>
      <button
        type="button"
        aria-label="No, thanks"
        onClick={decline}
        className="flex size-6 shrink-0 items-center justify-center text-muted hover:text-text touch:size-11"
      >
        ✕
      </button>
    </aside>
  );
}

function StepCard({ index, step, watching }: { index: number; step: Step; watching: boolean }) {
  const { go, end } = useTour.getState();
  const card = useRef<HTMLElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [hands, setHands] = useState(false);

  const measure = useEffectEvent(() => {
    const panel = panelOf(step);
    const height = card.current?.offsetHeight ?? 0;
    const width = card.current?.offsetWidth ?? 0;
    if (panel === null) return;
    const screen = { width: window.innerWidth, height: window.innerHeight };
    setPlaced(place(boxOf(panel), { width, height }, screen));
    setHands(step.hands !== undefined && panel.querySelector(step.hands.selector) !== null);
  });

  useLayoutEffect(() => {
    if (step.view !== null) useView.getState().show(step.view);
    // The panel comes to the front with the next render, which its size reports.
    const panel = panelOf(step);
    panel?.scrollIntoView({ block: "nearest" });
    const observer = new ResizeObserver(() => measure());
    if (panel !== null) observer.observe(panel);
    if (card.current !== null) observer.observe(card.current);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step]);

  // The keyboard goes on from the card, and back to where it was when the tour is over.
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => next.current?.focus({ preventScroll: true }), [step]);

  const last = index === STEPS.length - 1;
  const hint = hands && !watching ? step.hands?.text : undefined;
  return (
    <>
      <div
        aria-hidden="true"
        data-testid="tour-spot"
        className="pointer-events-none fixed z-30 shadow-[0_0_0_200vmax_rgb(0_0_0/0.55)] outline outline-accent transition-[top,left,width,height] duration-200 ease-out"
        style={placed === null ? { display: "none" } : { ...placed.spot }}
      />
      <section
        ref={card}
        role="dialog"
        aria-label={`Tour, step ${index + 1} of ${STEPS.length}`}
        aria-describedby="tour-text"
        data-testid="tour"
        onKeyDown={(event) => {
          if (event.key === "Escape") end();
          if (event.key === "ArrowRight" && !last) go(index + 1);
          if (event.key === "ArrowLeft" && index > 0) go(index - 1);
        }}
        className="fixed z-40 flex w-80 max-w-[calc(100vw-24px)] flex-col gap-2 border border-line-strong bg-raised p-4 shadow-[0_16px_48px_rgb(0_0_0/0.7)] transition-[top,left] duration-200 ease-out max-md:w-[calc(100vw-24px)]"
        style={placed === null ? { opacity: 0, top: 0, left: 0 } : { ...placed.card }}
      >
        <h2 className="text-figure font-medium">{step.title}</h2>
        <p id="tour-text" className="leading-relaxed text-muted" aria-live="polite">
          {step.text}
          {hint !== undefined && <span className="text-text"> {hint}</span>}
        </p>
        <div className="mt-1 flex items-center gap-2">
          <span className="num mr-auto text-muted">
            {index + 1} / {STEPS.length}
          </span>
          {!last && (
            <Button tone="ghost" onClick={end}>
              Skip
            </Button>
          )}
          {index > 0 && <Button onClick={() => go(index - 1)}>Back</Button>}
          <Button
            ref={next}
            tone="primary"
            data-testid="tour-next"
            onClick={() => (last ? end() : go(index + 1))}
          >
            {last ? "Done" : "Next"}
          </Button>
        </div>
      </section>
    </>
  );
}
