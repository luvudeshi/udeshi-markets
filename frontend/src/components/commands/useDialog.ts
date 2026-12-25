"use client";

import { useEffect, useRef } from "react";

import { useCommands, type CommandDialog } from "./commands-store";

/** The native dialog shown while ``name`` is the one open. Closing it, however that happens,
 * returns the focus to where it was. */
export function useDialog(name: CommandDialog) {
  const open = useCommands((state) => state.open === name);
  const dialog = useRef<HTMLDialogElement>(null);
  const outside = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  return {
    open,
    /** Closes at once, so that what follows can move the focus. */
    close: () => dialog.current?.close(),
    props: {
      "data-dialog": name,
      ref: dialog,
      // The event comes a moment later, when the other one may have been opened.
      onClose: () => {
        if (useCommands.getState().open === name) useCommands.getState().close();
      },
      // The dialog has no padding, so a press on the element itself is on the backdrop.
      // One that began inside, to select what was typed, is not meant to close it.
      onPointerDown: (event: React.PointerEvent) => {
        outside.current = event.target === dialog.current;
      },
      onClick: (event: React.MouseEvent) => {
        if (outside.current && event.target === dialog.current) dialog.current.close();
      },
    },
  };
}
