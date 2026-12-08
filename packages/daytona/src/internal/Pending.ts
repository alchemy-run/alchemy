import * as Output from "alchemy/Output";

/**
 * Whether a parent ref is pending because its resource is created or replaced
 * in this deploy.
 *
 * At `diff`, the engine hands a resource that is updated in place as a plain
 * object of its stable attributes (`project` becomes `{ projectId, ... }`),
 * and resolves an attribute ref (`project.projectId`) to its value when that
 * attribute is stable. What stays pending is a direct ref, or a stub of
 * direct refs, to a resource with nothing stable: one being created or
 * replaced. A computed ref (`Output.map(project, ...)`) stays pending through
 * any upstream change, so it is not counted.
 */
export const parentPending = (ref: unknown): boolean => {
  if (Output.isResourceExpr(ref)) return ref.stables === undefined;
  // A root with stables is updated in place; this attribute just isn't stable.
  if (Output.isPropExpr(ref)) return parentPending(ref.expr);
  if (Output.isExpr(ref)) return false;
  if (Array.isArray(ref)) return ref.some(parentPending);
  if (typeof ref === "object" && ref !== null && Object.getPrototypeOf(ref) === Object.prototype) {
    return Object.values(ref).some(parentPending);
  }
  return false;
};
