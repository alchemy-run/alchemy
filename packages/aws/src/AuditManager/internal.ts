/**
 * Audit Manager tag maps arrive as `{ [key]: string | undefined }` — narrow
 * to the `Record<string, string>` shape the Tags helpers expect.
 */
export const toTagRecord = (
  tags: { [key: string]: string | undefined } | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
