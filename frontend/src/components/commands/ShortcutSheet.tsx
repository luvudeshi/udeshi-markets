"use client";

import { Button } from "@/components/ui/controls";
import { buildCommands, SECTIONS, type CommandActions } from "@/lib/commands/registry";

import { commandState } from "./actions";
import { useCommands } from "./commands-store";
import { Key } from "./Keys";
import { useDialog } from "./useDialog";

/** Every command that has a key, with it. */
export function ShortcutSheet({ actions }: { actions: CommandActions }) {
  const dialog = useDialog("shortcuts");
  const singleKeys = useCommands((state) => state.singleKeys);
  const commands = dialog.open ? buildCommands(commandState(), actions) : [];
  return (
    <dialog
      {...dialog.props}
      aria-labelledby="shortcuts-title"
      data-testid="shortcut-sheet"
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(720px,calc(100vw-24px))] overflow-y-auto border border-line-strong bg-panel p-0 text-data text-text backdrop:bg-black/65"
    >
      <header className="flex h-9 items-center justify-between border-b border-line px-4 touch:h-12 touch:pr-1">
        <h2 id="shortcuts-title" className="text-figure font-medium">
          Keyboard shortcuts
        </h2>
        <Button
          tone="ghost"
          aria-label="Close"
          onClick={dialog.close}
          className="w-6 px-0 touch:w-11 touch:px-0"
        >
          ✕
        </Button>
      </header>
      <div className="gap-8 px-4 pt-3 pb-1 md:columns-2">
        {SECTIONS.map((section) => (
          <section key={section} className="mb-4 break-inside-avoid">
            <h3 className="label-caps mb-1">{section}</h3>
            <dl>
              {commands
                .filter((command) => command.section === section && command.keys !== undefined)
                .map((command) => (
                  <div
                    key={command.id}
                    data-command={command.id}
                    className="flex h-6 items-center justify-between gap-3 border-b border-line/60"
                  >
                    <dt>{command.about ?? command.title}</dt>
                    <dd className="flex gap-1">
                      <span className="sr-only">{command.keys?.[0]}</span>
                      {command.keys?.[0] !== undefined && <Key name={command.keys[0]} always />}
                      {command.confirm !== undefined && (
                        <span className="text-2xs text-muted">twice</span>
                      )}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-x-6 border-t border-line px-4 py-2 text-muted">
        <p>Shortcuts rest while you type or a dialog is open.</p>
        <label className="flex min-h-6 cursor-pointer items-center gap-2 text-text touch:min-h-11">
          <input
            type="checkbox"
            checked={singleKeys}
            onChange={(event) => useCommands.getState().setSingleKeys(event.target.checked)}
            className="size-3.5 accent-accent"
            data-testid="single-keys"
          />
          Use single keys
        </label>
      </footer>
    </dialog>
  );
}
