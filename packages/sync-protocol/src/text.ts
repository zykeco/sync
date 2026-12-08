/**
 * "a, b or c": a vocabulary as one phrase, for descriptions and guidance built
 * from the exported lists, so the text never drifts from them. One value reads
 * as itself, none as an empty string.
 */
export function joinOr(values: readonly string[]): string {
  if (values.length <= 1) return values[0] ?? '';
  return `${values.slice(0, -1).join(', ')} or ${values.at(-1)}`;
}
