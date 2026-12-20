import type { Code } from './protocol'

/** Shared by renderer guards and the offline installer. No host imports. */
export class Refusal extends Error {
  readonly code: Code
  constructor(code: Code) { super(code); this.code = code }
}
