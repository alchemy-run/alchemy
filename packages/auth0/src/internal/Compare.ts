/**
 * Whether an observed value already satisfies a desired one, for the sync
 * step of a reconcile: Auth0 answers nested settings with defaults filled
 * in, so a desired object matches when each of its keys matches (keys it
 * leaves out are not compared), and a list of plain values matches in any
 * order.
 */
export const sameValue = (observed: unknown, desired: unknown): boolean => {
  if (desired === undefined) return true;
  if (desired === null || typeof desired !== "object") {
    return observed === desired || (desired === null && observed === undefined);
  }
  if (Array.isArray(desired)) {
    if (!Array.isArray(observed) || observed.length !== desired.length) return false;
    if (desired.every((item) => item === null || typeof item !== "object")) {
      const seen = new Set(observed);
      return desired.every((item) => seen.has(item));
    }
    return desired.every((item, i) => sameValue(observed[i], item));
  }
  if (observed === null || typeof observed !== "object" || Array.isArray(observed)) return false;
  return Object.entries(desired).every(([key, value]) =>
    sameValue((observed as Record<string, unknown>)[key], value),
  );
};
