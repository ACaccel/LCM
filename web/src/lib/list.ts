/** Whether a name contains the search text, ignoring case and surrounding spaces. */
export function nameMatches(name: string, search: string): boolean {
  return name.toLowerCase().includes(search.trim().toLowerCase());
}
