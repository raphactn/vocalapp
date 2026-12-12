/** Validação dos argumentos de IPC: o renderer é tratado como não confiável. */
const fail = (what: string): never => {
  throw new Error(`Argumento inválido: ${what}`)
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const id = (v: unknown): string => (typeof v === 'string' && UUID.test(v) ? v : fail('id'))
export const text = (v: unknown, max = 300): string => (typeof v === 'string' && v.length <= max ? v : fail('texto'))
export const num = (v: unknown, min: number, max: number): number =>
  typeof v === 'number' && v >= min && v <= max ? v : fail('número')
export const int = (v: unknown, min: number, max: number): number => (Number.isInteger(v) ? num(v, min, max) : fail('inteiro'))
export const oneOf = <T>(v: unknown, options: readonly T[]): T => (options.includes(v as T) ? (v as T) : fail('opção'))
export const nullable = <T>(v: unknown, check: (v: unknown) => T): T | null => (v === null || v === undefined ? null : check(v))
export const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : fail('objeto')
export const list = <T>(v: unknown, check: (v: unknown) => T, max = 10000): T[] =>
  Array.isArray(v) && v.length <= max ? v.map(check) : fail('lista')
