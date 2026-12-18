/**
 * Polar's sandbox allows 100 requests a minute per organization, and a
 * burst over it locks the organization out for minutes (`Retry-After: 764`
 * after one full-suite run). Every Polar test and hook holds this label, so
 * the suites take turns instead of bursting together.
 */
export const polarSandbox = "polar:sandbox";
