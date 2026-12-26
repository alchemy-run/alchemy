import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

export async function encryptValue(plaintext: string, publicKey: string): Promise<string> {
  const mod = await import("libsodium-wrappers");
  // Bun/ESM interop: the actual sodium API lives on `.default` when the
  // CJS module is wrapped, but is the module itself under other loaders.
  const sodium: typeof import("libsodium-wrappers") = (mod as any).default ?? mod;
  await sodium.ready;
  const binKey = sodium.from_base64(publicKey, sodium.base64_variants.ORIGINAL);
  const binMessage = sodium.from_string(plaintext);
  const encrypted = sodium.crypto_box_seal(binMessage, binKey);
  return sodium.to_base64(encrypted, sodium.base64_variants.ORIGINAL);
}

/**
 * Which repositories in the organization can read an organization secret or
 * variable: every repository (`all`), every private and internal repository
 * (`private`), or only the repositories in `selectedRepositoryIds`
 * (`selected`).
 */
export type OrganizationVisibility = "all" | "private" | "selected";

/**
 * `selectedRepositoryIds` was set on an organization secret or variable
 * whose `visibility` isn't `selected`, which GitHub rejects.
 */
export class SelectedRepositoriesWithoutSelectedVisibility extends Data.TaggedError(
  "SelectedRepositoriesWithoutSelectedVisibility",
)<{
  readonly secretName: string;
  readonly visibility: OrganizationVisibility;
}> {
  override get message(): string {
    return `${this.secretName} sets selectedRepositoryIds with visibility "${this.visibility}"; set visibility to "selected" to choose repositories`;
  }
}

/**
 * The visibility an organization secret or variable is written with,
 * defaulting to `private`; fails when a repository selection comes with any
 * other visibility.
 */
export const desiredVisibility = (props: {
  name: string;
  visibility?: OrganizationVisibility;
  selectedRepositoryIds?: number[];
}): Effect.Effect<OrganizationVisibility, SelectedRepositoriesWithoutSelectedVisibility> => {
  const visibility = props.visibility ?? "private";
  return visibility !== "selected" && props.selectedRepositoryIds !== undefined
    ? Effect.fail(
        new SelectedRepositoriesWithoutSelectedVisibility({ secretName: props.name, visibility }),
      )
    : Effect.succeed(visibility);
};

/** Whether two repository ID lists hold the same set of IDs. */
export const sameRepositoryIds = (a: readonly number[], b: readonly number[]): boolean => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
};
