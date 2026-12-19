/** Only a scoped, local caller holding the exact options object can set a one-use PNG target. */
const targets = new WeakMap<object, () => string>()
export function withPngDestination(options: object, target: () => string) {
  targets.set(options, target)
  return () => targets.delete(options)
}
export function takePngDestination(options: object) {
  const target = targets.get(options)
  targets.delete(options)
  return target
}
