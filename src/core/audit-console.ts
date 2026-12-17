/** Detailed console output is opt-in. A renderer override takes precedence over its launch environment. */
let consoleEnvDefault: boolean | undefined
export function isRuntimeAuditConsoleRequested(): boolean {
  const override = (globalThis as { __inkchapter_audit_console__?: unknown }).__inkchapter_audit_console__
  if (typeof override === 'boolean') return override
  if (consoleEnvDefault === undefined) {
    try {
      const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      consoleEnvDefault = proc?.env?.INKCHAPTER_AUDIT_CONSOLE === '1'
    } catch {
      consoleEnvDefault = false
    }
  }
  return consoleEnvDefault
}
