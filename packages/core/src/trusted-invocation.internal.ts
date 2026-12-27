/**
 * Internal trusted invocation primitives (TB-11).
 * Captures native `Reflect.apply` and `Object.getPrototypeOf` during module initialization
 * so post-load mutations to `Function.prototype.call`, `Function.prototype.apply`,
 * `Reflect.apply`, or `Object.getPrototypeOf` cannot intercept Governance's internal
 * trusted prototype-method invocations or prototype-identity checks.
 * NOT exported from `packages/core/src/index.ts`.
 */

const nativeReflectApply = Reflect.apply;
const nativeGetPrototypeOf = Object.getPrototypeOf;

export function trustedApply<TThis, TArgs extends readonly unknown[], TResult>(
  fn: (this: TThis, ...args: TArgs) => TResult,
  thisArg: TThis,
  args: TArgs,
): TResult {
  return nativeReflectApply(fn, thisArg, args);
}

export function trustedGetPrototypeOf(target: object): object | null {
  return nativeGetPrototypeOf(target);
}
