/** Finding a command by what is typed: every word must start, or be inside, one of its words. */

interface Searchable {
  title: string;
  section: string;
  /** Other words for it. */
  keywords?: string;
}

/** How well one typed word matches: 0 best, null not at all. */
function rank(word: string, item: Searchable): number | null {
  const title = item.title.toLowerCase();
  if (title.startsWith(word)) return 0;
  if (title.split(/[^\p{L}\p{N}.%×]+/u).some((part) => part.startsWith(word))) return 1;
  const others = `${item.section} ${item.keywords ?? ""}`.toLowerCase().split(/\s+/);
  if (others.some((part) => part.startsWith(word))) return 2;
  // Inside a word, only something long enough to mean it.
  return word.length > 2 && title.includes(word) ? 3 : null;
}

/** The items that match everything typed, best first, else in their own order. */
export function search<T extends Searchable>(items: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  const found: { item: T; score: number }[] = [];
  for (const item of items) {
    let score: number | null = 0;
    for (const word of words) {
      const one = rank(word, item);
      score = one === null || score === null ? null : score + one;
    }
    if (score !== null) found.push({ item, score });
  }
  return found.sort((a, b) => a.score - b.score).map(({ item }) => item);
}
