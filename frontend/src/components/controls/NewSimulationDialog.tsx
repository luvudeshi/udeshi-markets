"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { Button, Field, Select, TextInput } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { fmtInt } from "@/lib/format";
import { usePoll } from "@/lib/hooks";
import { openMarket } from "@/lib/markets";
import { loadPresets } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";

import { useControls } from "./controls-store";
import { describeError, type ErrorDescription } from "@/lib/errors";
import {
  AGENT_FIELDS,
  DEFAULT_FORM,
  DEFAULT_PAIR,
  MARKET_FIELDS,
  RUN_FIELDS,
  agentTotal,
  fromRequest,
  toRequest,
  type FieldKey,
  type FieldSpec,
  type FormValues,
} from "./simulation-form";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 border-b border-line px-4 pt-3 pb-4 last:border-b-0">
      {/* Floated so it lays out as an ordinary heading, not inside the fieldset's border. */}
      <legend className="label-caps float-left mb-2.5 w-full font-medium text-text">{title}</legend>
      <div className="clear-both">{children}</div>
    </fieldset>
  );
}

function NumberField({
  spec,
  value,
  onChange,
}: {
  spec: FieldSpec;
  value: string;
  onChange: (key: FieldKey, value: string) => void;
}) {
  return (
    <Field label={spec.label} hint={spec.hint}>
      <TextInput
        type="number"
        inputMode="decimal"
        name={spec.key}
        min={spec.min}
        max={spec.max}
        step={spec.integer ? 1 : "any"}
        value={value}
        onChange={(event) => onChange(spec.key, event.target.value)}
        className="invalid:border-ask/70"
        title={spec.hint}
      />
    </Field>
  );
}

/**
 * Configures and creates a simulation: run settings, the agent population and the market
 * environment. A native modal <dialog>: the page behind it is inert, focus stays inside, and
 * Escape closes it. Entered values are kept between openings.
 */
export function NewSimulationDialog() {
  const api = useApi();
  const open = useControls((state) => state.dialogOpen);
  const dialog = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<FormValues>(DEFAULT_FORM);
  const [error, setError] = useState<ErrorDescription | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const set = (key: FieldKey, value: string) =>
    setValues((previous) => ({ ...previous, [key]: value }));
  /** The preset the form was last filled in with. */
  const [base, setBase] = useState("");
  const total = agentTotal(values);
  const presets = usePoll(open ? "presets" : null, () => loadPresets(api), null).data ?? [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = toRequest(values);
    if ("problems" in result) {
      const message = "Some fields are not numbers";
      setError({ code: "invalid_input", message, title: message, lines: result.problems });
      return;
    }
    setBusy(true);
    setError(null);
    const before = useTerminal.getState().simulationId;
    try {
      await openMarket(api, result.request, { start: values.startNow });
      useControls.getState().closeDialog();
    } catch (caught) {
      // Created, but not started: it is on screen, where it can be started.
      if (useTerminal.getState().simulationId !== before) {
        useControls.getState().closeDialog();
        useControls.getState().notify(caught);
      } else setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      onClose={() => {
        useControls.getState().closeDialog();
        setError(null);
      }}
      aria-labelledby="new-simulation-title"
      data-testid="new-simulation-dialog"
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(820px,calc(100vw-24px))] overflow-hidden border border-line-strong bg-panel p-0 text-data text-text backdrop:bg-black/65"
    >
      <form noValidate onSubmit={submit} className="flex max-h-[calc(100dvh-34px)] flex-col">
        <header className="flex h-9 shrink-0 items-center touch:h-12 touch:pr-1 justify-between border-b border-line px-4">
          <h2 id="new-simulation-title" className="text-figure font-medium tracking-wide">
            New simulation
          </h2>
          <div className="flex items-center gap-2">
            <span className="text-2xs text-faint touch:hidden">Esc to close</span>
            <Button
              tone="ghost"
              aria-label="Close"
              onClick={() => useControls.getState().closeDialog()}
              className="w-6 px-0 touch:w-11 touch:px-0"
            >
              ✕
            </Button>
          </div>
        </header>

        <div className="grid shrink-0 grid-cols-2 gap-3 border-b border-line px-4 py-3">
          <Field label="Start from">
            <Select
              name="preset"
              value={base}
              onChange={(event) => {
                const preset = presets.find((item) => item.id === event.target.value);
                setBase(event.target.value);
                setValues(preset === undefined ? DEFAULT_FORM : fromRequest(preset));
              }}
            >
              <option value="">The defaults</option>
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name">
            <TextInput
              name="name"
              maxLength={60}
              placeholder="Optional"
              value={values.name}
              onChange={(event) =>
                setValues((previous) => ({ ...previous, name: event.target.value }))
              }
            />
          </Field>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-2 md:divide-x md:divide-line">
          <div className="min-w-0">
            <Section title="Run">
              <div className="grid grid-cols-3 items-end gap-x-3 gap-y-2.5">
                {RUN_FIELDS.map((spec) => (
                  <NumberField key={spec.key} spec={spec} value={values[spec.key]} onChange={set} />
                ))}
              </div>
            </Section>
            <Section title="Agents">
              <div className="grid grid-cols-3 items-end gap-x-3 gap-y-2.5">
                {AGENT_FIELDS.map((spec) => (
                  <NumberField key={spec.key} spec={spec} value={values[spec.key]} onChange={set} />
                ))}
              </div>
              <p className="mt-2.5 text-muted">
                <span className="num text-text" data-testid="agent-total">
                  {total === null ? "—" : fmtInt(total)}
                </span>{" "}
                agents in total (at most 500), each assigned an instrument in turn; pairs traders
                trade a pair.
              </p>
            </Section>
          </div>
          <div className="min-w-0">
            <Section title="Market environment">
              <div className="grid grid-cols-2 items-end gap-x-3 gap-y-2.5">
                {MARKET_FIELDS.map((spec) => (
                  <NumberField key={spec.key} spec={spec} value={values[spec.key]} onChange={set} />
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 touch:min-h-11">
                <input
                  type="checkbox"
                  name="pair"
                  checked={values.pair}
                  onChange={(event) =>
                    setValues((previous) => ({ ...previous, pair: event.target.checked }))
                  }
                  className="size-3.5 shrink-0 accent-accent touch:size-5"
                />
                <span>
                  {DEFAULT_PAIR.leader}/{DEFAULT_PAIR.follower} pair
                  <span className="text-muted">
                    {" "}
                    — {DEFAULT_PAIR.follower} follows {DEFAULT_PAIR.leader} with mean-reverting
                    deviations
                  </span>
                </span>
              </label>
              <p className="mt-2 text-muted">
                Rates are per hour of simulated time; impacts are changes in log value (0.01 is
                about 1%). Fundamental values stay hidden from the agents.
              </p>
            </Section>
          </div>
        </div>

        {error !== null && (
          <div
            role="alert"
            data-testid="new-simulation-error"
            className="shrink-0 border-t border-ask/40 bg-ask-soft px-4 py-2 text-ask"
          >
            <p className="font-medium">{error.title}</p>
            {error.lines.length > 0 && (
              <ul className="num mt-1 list-none space-y-0.5 text-data">
                {error.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <footer className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-3 border-t border-line px-4 touch:py-2">
          <label className="flex items-center gap-2 touch:min-h-11">
            <input
              type="checkbox"
              name="startNow"
              checked={values.startNow}
              onChange={(event) =>
                setValues((previous) => ({ ...previous, startNow: event.target.checked }))
              }
              className="size-3.5 shrink-0 accent-accent touch:size-5"
            />
            <span>Start immediately</span>
          </label>
          <div className="flex items-center gap-2">
            <Button
              tone="ghost"
              onClick={() => {
                setBase("");
                setValues(DEFAULT_FORM);
              }}
              disabled={busy}
            >
              Defaults
            </Button>
            <Button onClick={() => useControls.getState().closeDialog()} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" tone="primary" disabled={busy} data-testid="sim-create">
              {busy ? "Creating…" : "Create simulation"}
            </Button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
