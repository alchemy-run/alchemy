import * as secrets from "@distilled.cloud/daytona-v2/secrets";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CreateSecret, type CreateSecretClient, type CreateSecretOptions } from "./CreateSecret.ts";
import { NameOutsidePrefix } from "./CreateVolume.ts";
import { makeProjectAccess } from "./DaytonaBindings.ts";
import { ensureSecret, getSecretByName, toSecretAttributes } from "./Secret.ts";

/** {@link CreateSecret} over Daytona v2's HTTP API; works on any host. */
export const CreateSecretHttp = Layer.effect(
  CreateSecret,
  Effect.gen(function* () {
    const access = yield* makeProjectAccess;
    return Effect.fn(function* (options?: CreateSecretOptions) {
      const prefix = options?.prefix;
      const { authorize } = yield* access("Secrets", [
        "read:secrets",
        "write:secrets",
        "delete:secrets",
      ]);

      const checkPrefix = (name: string) =>
        prefix !== undefined && !name.startsWith(prefix)
          ? Effect.fail(new NameOutsidePrefix({ objectName: name, prefix }))
          : Effect.void;

      const matchesPrefix = (name: string) => prefix === undefined || name.startsWith(prefix);

      const client: CreateSecretClient = {
        set: (input) =>
          Effect.gen(function* () {
            yield* checkPrefix(input.name);
            return yield* authorize(
              ensureSecret({
                name: input.name,
                value: input.value,
                allowedDomains: input.allowedDomains,
                description: input.description,
              }),
            );
          }),
        get: (name) =>
          !matchesPrefix(name)
            ? Effect.succeed(undefined)
            : authorize(getSecretByName(name)).pipe(
                Effect.map((s) => (s ? toSecretAttributes(s, "") : undefined)),
              ),
        list: () =>
          authorize(
            secrets.listSecrets.items({}).pipe(
              Stream.catchTag("Gone", () =>
                secrets.searchSecrets.items(prefix !== undefined ? { name_prefix: prefix } : {}),
              ),
              Stream.runCollect,
              Effect.map((all) =>
                Array.from(all)
                  .filter((s) => matchesPrefix(s.name))
                  .map((s) => toSecretAttributes(s, "")),
              ),
            ),
          ),
        search: (input) =>
          Effect.gen(function* () {
            if (prefix !== undefined && input?.name_prefix !== undefined) {
              yield* checkPrefix(input.name_prefix);
            }
            const page = yield* authorize(
              secrets.searchSecrets({
                ...input,
                name_prefix: input?.name_prefix ?? prefix,
              }),
            );
            return prefix === undefined
              ? page
              : { ...page, secrets: page.secrets.filter((s) => matchesPrefix(s.name)) };
          }),
        delete: (name) =>
          Effect.gen(function* () {
            yield* checkPrefix(name);
            yield* authorize(
              secrets.deleteSecret({ name }).pipe(
                Effect.asVoid,
                Effect.catchTag("NotFound", () => Effect.void),
              ),
            );
          }),
      };
      return client;
    });
  }),
);
