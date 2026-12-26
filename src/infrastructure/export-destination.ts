/** Only a scoped, local caller holding the exact options object can set a one-use PNG target. */
type Target = (() => string) & { beforePart?(): Promise<void>; check?(): void; complete?(count: number): void }
const targets = new WeakMap<object, Target>()
export function withPngDestination(options: object, target: Target) {
  targets.set(options, target)
  return () => targets.delete(options)
}
export function takePngDestination(options: object) {
  const target = targets.get(options)
  targets.delete(options)
  return target
}
