"use client";

import type { ComponentPropsWithRef, ReactNode, SelectHTMLAttributes } from "react";

import { useRoving } from "./roving";

type Tone = "default" | "primary" | "accent" | "bid" | "ask" | "ghost";

/** "primary" is solid, and meant for the one action a view is about; "accent" invites without
 * claiming to be that. (Red text on a stronger red
 * than this one's under the pointer would be under 4.5:1.) */
const TONES: Record<Tone, string> = {
  default: "border-line-strong bg-raised text-text hover:bg-hover",
  primary: "border-accent bg-accent text-bg hover:border-accent/85 hover:bg-accent/85",
  accent: "border-accent/60 bg-raised text-accent hover:bg-accent-soft",
  bid: "border-bid/60 bg-bid-soft text-bid hover:border-bid hover:bg-bid/25",
  ask: "border-ask/60 bg-ask-soft text-ask hover:border-ask hover:bg-ask/18",
  ghost: "border-transparent bg-transparent text-muted hover:bg-hover hover:text-text",
};

export function Button({
  tone = "default",
  className = "",
  type = "button",
  ...props
}: ComponentPropsWithRef<"button"> & { tone?: Tone }) {
  return (
    <button
      type={type}
      className={`inline-flex h-6 items-center justify-center gap-1 rounded-[2px] border px-2 text-data font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 touch:h-11 touch:px-3.5 touch:text-figure ${TONES[tone]} ${className}`}
      {...props}
    />
  );
}

/** A row of mutually exclusive options (intervals, speeds, sides). */
export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
  format = String,
  disabled = false,
}: {
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  format?: (value: T) => ReactNode;
  disabled?: boolean;
}) {
  const roving = useRoving({ keys: options, current: value });
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-[2px] border border-line-strong"
      {...roving.group}
    >
      {options.map((option) => {
        const selected = option === value;
        return (
          <button
            key={String(option)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(option)}
            {...roving.item(option)}
            className={`num h-5.5 px-1.5 text-2xs transition-colors not-first:border-l not-first:border-line-strong disabled:opacity-40 touch:h-11 touch:min-w-11 touch:px-2.5 touch:text-data ${
              selected ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-text"
            }`}
          >
            {format(option)}
          </button>
        );
      })}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="label-caps" title={hint}>
        {label}
      </span>
      {children}
    </label>
  );
}

const INPUT =
  "num h-7 w-full min-w-0 rounded-[2px] border border-control bg-bg px-2 text-data text-text placeholder:text-faint focus:border-accent/70 focus:outline-none disabled:opacity-50 touch:h-11 touch:text-base";

export function TextInput({ className = "", ...props }: ComponentPropsWithRef<"input">) {
  return <input className={`${INPUT} ${className}`} {...props} />;
}

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${INPUT} pr-6 ${className}`} {...props} />;
}

/** Tabs for switching a panel's content. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  controls,
  className = "gap-3.5",
}: {
  tabs: readonly { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  /** The id of the element whose content the tabs switch. */
  controls?: string;
  className?: string;
}) {
  const roving = useRoving({ keys: tabs.map((tab) => tab.id), current: value, onMove: onChange });
  return (
    <div
      role="tablist"
      aria-label={label}
      className={`flex h-full items-stretch touch:self-stretch ${className}`}
      {...roving.group}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          aria-controls={controls}
          onClick={() => onChange(tab.id)}
          {...roving.item(tab.id)}
          className={`panel-title -mb-px border-b-2 transition-colors touch:min-w-11 touch:px-1 ${
            tab.id === value ? "border-accent" : "border-transparent text-muted hover:text-text"
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
