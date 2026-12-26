import {
  type Captured,
  captureFields,
  changedFields,
  hasFields,
  mergeBodies,
  releaseFields,
  restoreBody,
  type Unset,
} from "./Singleton.ts";

/**
 * Plain helpers for the tenant settings singletons whose props map one to
 * one onto the fields of a `GET`/`PATCH` pair (the attack protection
 * settings): camelCase prop → Management API field, and the capture and
 * restore plan of `internal/Singleton.ts` around one PATCH.
 */

/** Prop name → Management API field name. */
export type FieldMap = Readonly<Record<string, string>>;

/** The PATCH body of the props that are set. */
export const wireOf = (fields: FieldMap, props: object | undefined): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  for (const [prop, wire] of Object.entries(fields)) {
    const value = (props as Record<string, unknown> | undefined)?.[prop];
    if (value !== undefined) body[wire] = value;
  }
  return body;
};

/** The observed settings under their prop names. */
export const propsOf = (
  fields: FieldMap,
  observed: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).map(([prop, wire]) => [prop, observed[wire]]));

/** Auth0 returns every attack protection field, so a captured `null` is left as it is. */
const leave: Unset = () => undefined;

/**
 * The PATCH a reconcile sends, or `undefined` when the tenant already
 * matches: the fields the props set, plus the fields the props no longer
 * set written back to their captured values. `captured` is the capture to
 * store: the values each field had before the stack first set it.
 */
export const planSync = (
  desired: Record<string, unknown>,
  observed: Record<string, unknown>,
  previous: Captured | undefined,
  unset: Unset = leave,
): { body: Record<string, unknown> | undefined; captured: Captured } => {
  const { kept, released } = releaseFields(captureFields(previous, desired, observed), desired);
  const body = mergeBodies(
    changedFields(observed, restoreBody(released, unset)),
    changedFields(observed, desired),
  );
  return { body: hasFields(body) ? body : undefined, captured: kept };
};

/**
 * Like {@link planSync}, but the body holds every field the props set (and
 * the released fields written back) whatever is observed: for endpoints
 * whose reads can lag a write by seconds (Guardian's settings, observed
 * 2026-12-11), where a stale read must never skip a write. The observed
 * values serve only the first capture.
 */
export const planWrite = (
  desired: Record<string, unknown>,
  observed: Record<string, unknown>,
  previous: Captured | undefined,
  unset: Unset = leave,
): { body: Record<string, unknown> | undefined; captured: Captured } => {
  const { kept, released } = releaseFields(captureFields(previous, desired, observed), desired);
  const body = mergeBodies(restoreBody(released, unset), desired);
  return { body: hasFields(body) ? body : undefined, captured: kept };
};

/**
 * The body that writes every captured value back whatever is observed (see
 * {@link planWrite}), or `undefined` when nothing was captured.
 */
export const restoreAll = (
  captured: Captured | undefined,
  unset: Unset = leave,
): Record<string, unknown> | undefined => {
  const body = restoreBody(captured ?? {}, unset);
  return hasFields(body) ? body : undefined;
};

/**
 * A full body for an endpoint whose `PUT` requires every field (Guardian's
 * settings): each field of `fields` as observed, with `body` over it.
 */
export const putBody = (
  fields: FieldMap,
  observed: Record<string, unknown>,
  body: Record<string, unknown>,
): Record<string, unknown> => {
  const full: Record<string, unknown> = {};
  for (const wire of Object.values(fields)) {
    if (observed[wire] !== undefined && observed[wire] !== null) full[wire] = observed[wire];
  }
  return { ...full, ...body };
};

/** The PATCH that writes the captured values back, or `undefined` when they already hold. */
export const planRestore = (
  observed: Record<string, unknown>,
  captured: Captured | undefined,
  unset: Unset = leave,
): Record<string, unknown> | undefined => {
  const body = changedFields(observed, restoreBody(captured ?? {}, unset));
  return hasFields(body) ? body : undefined;
};

/**
 * The base a full `PUT` fills its unmanaged fields from: what the stack
 * last wrote (its attributes hold the `PUT` response) over what is
 * observed. An endpoint whose reads lag a write (Guardian's settings) would
 * otherwise write a stale read back, undoing the previous deploy.
 */
export const withLastWritten = (
  fields: FieldMap,
  observed: Record<string, unknown>,
  output: object | undefined,
): Record<string, unknown> => ({ ...observed, ...wireOf(fields, output) });
