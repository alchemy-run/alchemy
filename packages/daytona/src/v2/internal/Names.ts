import { createPhysicalName } from "alchemy/PhysicalName";
import * as Effect from "effect/Effect";

/**
 * The name alchemy generates for a Daytona v2 object when the user gives none:
 * `<stack>-<id>-<stage>-<suffix>`, lowercase. Resources without labels
 * (volumes, secrets, images, snapshots, API keys, projects) use this name as
 * their ownership marker.
 */
export const physicalName = (id: string, maxLength = 63, style: NameStyle = "dns") =>
  createPhysicalName({ id, maxLength, delimiter: "-", lowercase: true }).pipe(
    Effect.map((name) => (style === "env" ? toEnvName(name) : name)),
  );

/**
 * `dns`: lowercase letters, digits and hyphens. `env`: an environment-variable
 * name (`[A-Za-z_][A-Za-z0-9_]*`), as Daytona requires for secrets.
 */
export type NameStyle = "dns" | "env";

const toEnvName = (name: string) => {
  const safe = name.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(safe) ? `_${safe}` : safe;
};

/** The user's name, the name already in state, or the generated name. */
export const resolveName = Effect.fn(function* (
  id: string,
  name: string | undefined,
  existing?: string,
  maxLength?: number,
  style?: NameStyle,
) {
  return name ?? existing ?? (yield* physicalName(id, maxLength, style));
});

/**
 * Whether an object found by `name` is ours: a name in state always is; a
 * user-chosen name with no state is not (adopting it needs `--adopt`); a
 * generated name is.
 */
export const isOwnedName = Effect.fn(function* (
  id: string,
  name: string,
  inState: boolean,
  maxLength?: number,
  style?: NameStyle,
) {
  if (inState) return true;
  return name === (yield* physicalName(id, maxLength, style));
});
