import { expect } from "@alchemy.run/test";

/**
 * An App name is a DNS label, so Fly accepts up to 63 characters: a
 * generated App name keeps the whole `{stack}-{id}-{stage}-` prefix and its
 * 16-character instance suffix up to that length, and is clipped only past it.
 */
export const expectGeneratedAppName = (
  stack: { readonly name: string; readonly stage: string },
  id: string,
  appName: string,
) => {
  const prefix = `${stack.name}-${id}-${stack.stage}-`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const untruncated = prefix.length + 16;
  expect(appName).toMatch(/^[a-z][a-z0-9-]*$/);
  expect(appName.length).toEqual(Math.min(63, untruncated));
  if (untruncated <= 63) expect(appName.startsWith(prefix)).toBe(true);
};

/** A per-stage explicit name longer than 30 characters, at most 63. */
export const longAppName = (stage: string, label: string) => {
  const name = `${label}-${stage.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}-explicit-app-name`
    .slice(0, 63)
    .replace(/-+$/, "");
  expect(name.length).toBeGreaterThan(30);
  return name;
};
