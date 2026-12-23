/**
 * Add notes to a transaction without losing what is already there, such as
 * bank statement details. Adding the same notes twice has no effect.
 */
export function appendNotes(existing: string | null | undefined, added: string): string {
  const current = existing?.trim();
  if (!current) return added;
  if (current.includes(added.trim())) return current;
  return `${current}\n\n${added}`;
}
