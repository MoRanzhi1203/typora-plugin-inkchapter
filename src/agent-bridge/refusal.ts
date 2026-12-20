import type { Code, Permission } from './protocol'

/** Shared by renderer guards and the offline installer. No host imports. */
export class Refusal extends Error {
  readonly code: Code
  readonly missing?: readonly Permission[]
  constructor(code: Code, missing?: readonly Permission[]) { super(code); this.code = code; this.missing = missing }
}
