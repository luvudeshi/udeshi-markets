/**
 * The terminal's keyboard shortcuts: which key does what, and how a key is written. This table
 * is the only place a key is named. The handler, the palette, the shortcut sheet and every
 * tooltip read it (see registry.ts and docs/frontend.md).
 *
 * A key is what the event reports as its `key`, in lower case, after "shift+" for a letter
 * typed with Shift and "mod+" with Cmd or Ctrl. The first of several is the one shown.
 */
export const KEYS = {
  palette: ["mod+k"],
  shortcuts: ["?"],
  toggle: ["space"],
  step: ["."],
  faster: ["+", "="],
  slower: ["-", "_"],
  finer: ["["],
  wider: ["]"],
  buy: ["b"],
  sell: ["s"],
  "cancel-all": ["x"],
  flatten: ["f"],
  news: ["n"],
  move: ["m"],
  "panel-book": ["o"],
  "panel-tape": ["t"],
  "panel-portfolio": ["p"],
  "panel-agents": ["a"],
  "panel-analytics": ["g"],
  "panel-headlines": ["h"],
  "new-market": ["shift+n"],
  share: ["l"],
} as const satisfies Record<string, readonly string[]>;

export type Shortcut = keyof typeof KEYS;

/** The key that shows the market at ``index`` (from 0): 1 to 9. */
export function symbolKey(index: number): string | undefined {
  return index < 9 ? String(index + 1) : undefined;
}

interface KeyPress {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/** The name of a key press, as the table writes it; null for one that is never a shortcut. */
export function keyName(press: KeyPress): string | null {
  if (press.altKey) return null;
  const key = press.key === " " ? "space" : press.key.toLowerCase();
  if (press.ctrlKey || press.metaKey) return press.shiftKey ? null : `mod+${key}`;
  // For anything but a letter, Shift is part of how the character is typed ("?", "+").
  return press.shiftKey && /^[a-z]$/.test(key) ? `shift+${key}` : key;
}

const NAMES: Record<string, string> = { space: "Space", "-": "−" };

/** A key as it is printed on one: ⌘K or Ctrl K, Shift N, Space, −. */
export function keyLabel(key: string, mac: boolean): string {
  const [modifier, name] = key.includes("+") && key.length > 1 ? key.split("+", 2) : [null, key];
  const text = NAMES[name ?? ""] ?? (name ?? "").toUpperCase();
  if (modifier === "mod") return mac ? `⌘${text}` : `Ctrl ${text}`;
  return modifier === "shift" ? (mac ? `⇧${text}` : `Shift ${text}`) : text;
}

/** A tooltip that ends with the key that does the same: "Pause (Space)". Only for keys without
 * a modifier, which are written alike everywhere. */
export function withKey(title: string, shortcut: Shortcut): string {
  return `${title} (${keyLabel(KEYS[shortcut][0], false)})`;
}
