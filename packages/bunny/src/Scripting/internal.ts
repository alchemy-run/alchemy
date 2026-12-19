import type * as scripting from "@distilled.cloud/bunny/scripting";
import { reveal } from "alchemy/Util/Redaction";
import { sha256 } from "alchemy/Util/sha256";
import type * as Redacted from "effect/Redacted";

/**
 * SHA-256 of a secret's value. bunny.net never returns a secret once it is
 * set, so this hash, kept in the resource's attributes, is how a changed
 * value is told from an unchanged one.
 */
export const valueHash = (value: Redacted.Redacted<string>) => {
  const plain = reveal(value);
  return sha256(plain);
};

/** The variable named `name` among a script's variables. */
export const variableNamed = (
  variables: ReadonlyArray<scripting.EdgeScriptVariableModel> | null | undefined,
  name: string,
) => (variables ?? []).find((variable) => variable.Name === name);

/** The secret named `name` among a script's secrets. */
export const secretNamed = (
  secrets: ReadonlyArray<scripting.EdgeScriptSecretModel> | null | undefined,
  name: string,
) => (secrets ?? []).find((secret) => secret.Name === name);
