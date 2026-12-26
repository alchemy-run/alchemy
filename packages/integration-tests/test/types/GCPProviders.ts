import * as Axiom from "@alchemy.run/axiom";
import * as GCP from "@alchemy.run/gcp";
import type { ProfileStore } from "alchemy/Auth/Profile";
import * as Layer from "effect/Layer";

type Provided = Layer.Success<ReturnType<typeof GCP.providers>>;
type Required = Layer.Services<ReturnType<typeof GCP.providers>>;

// `GCP.providers()` names what it provides, so a stack can see it.
export const _provides: [GCP.Providers] extends [Provided] ? true : never = true;
// @ts-expect-error It is not `any`: it does not provide every service.
export const _notAny: [ProfileStore] extends [Provided] ? true : never = true;
// The profile store it reads is built inside, not asked of the stack, so it
// merges with another provider that builds its own.
// @ts-expect-error The profile store is not a requirement.
export const _noProfileStore: [ProfileStore] extends [Required] ? true : never = true;

export const _merged = Layer.mergeAll(GCP.providers(), Axiom.providers());
