const isBytes32 = (value: string): boolean => /^0x[0-9a-f]{64}$/i.test(value)

/** Splits categories into bytes32 hex, in the lowercase form the archive stores, and decoded text. */
export const splitCategories = (category: string | string[]): { hex: string[]; text: string[] } => {
  const categories = [category].flat()
  return {
    hex: categories.filter(isBytes32).map((value) => value.toLowerCase()),
    text: categories.filter((value) => !isBytes32(value)),
  }
}

/** An ILIKE pattern that finds `text` as written: `%` and `_` in it are not wildcards. */
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`
