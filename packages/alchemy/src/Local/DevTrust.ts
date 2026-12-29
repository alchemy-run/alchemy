import { delimiter } from "node:path";
import { DEV_CA_CERTS_ENV, trustedCertificates } from "@alchemy.run/node-utils/trust";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Contributions from "../Contributions.ts";

export { DEV_CA_CERTS_ENV };

/**
 * {@link DEV_CA_CERTS_ENV} naming the CA files providers contribute (see
 * {@link Contributions.LocalDev.caCertificateFiles}), for the environment of a process
 * `alchemy dev` spawns. Named even when no file exists yet: providers can
 * create theirs during the first apply, and readers look each time they start.
 */
export const trustEnv = Effect.fn("DevTrust.trustEnv")(function* () {
  const files = yield* Contributions.localDev().pipe(
    Effect.map(({ caCertificateFiles }) => caCertificateFiles),
    Effect.catchTag("ContributionError", (error) =>
      Effect.logWarning(error.message).pipe(Effect.as([] as ReadonlyArray<string>)),
    ),
  );
  return { [DEV_CA_CERTS_ENV]: files.join(delimiter) };
});

/**
 * The environment `alchemy dev` gives the processes it spawns itself (the exec
 * child and the RPC sidecars): {@link trustEnv}, plus a bundle of every CA
 * trusted at this moment (see {@link nodeEnv}). The bundle is removed when the
 * scope closes.
 */
export const env = Effect.fn("DevTrust.env")(function* () {
  const path = yield* Path.Path;
  const trust = yield* trustEnv();
  const bundle = yield* bundleEnv(trust[DEV_CA_CERTS_ENV]);
  // The bundle replaces the caller's NODE_EXTRA_CA_CERTS in the processes
  // spawned here, so name the caller's own file in the list they read fresh:
  // a change to it still reaches the next Worker or `Command.Dev` start.
  // oxlint-disable-next-line node/no-process-env, effecttsgo/process-env-in-effect -- reads what child processes inherit, not configuration
  const caller = yield* Effect.sync(() => process.env.NODE_EXTRA_CA_CERTS);
  const files = [
    ...(caller && bundle.NODE_EXTRA_CA_CERTS ? [path.resolve(caller)] : []),
    ...(trust[DEV_CA_CERTS_ENV] ? [trust[DEV_CA_CERTS_ENV]] : []),
  ].join(delimiter);
  return { ...bundle, [DEV_CA_CERTS_ENV]: files };
});

const writeBundle = Effect.fn("DevTrust.writeBundle")(function* (
  certificates: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-dev-trust-" });
  const bundle = path.join(directory, "ca.pem");
  yield* fs.writeFileString(bundle, `${certificates.join("\n")}\n`);
  return bundle;
});

/**
 * The environment for a Node or Bun process started during `alchemy dev`.
 *
 * Node reads `NODE_EXTRA_CA_CERTS` once, at startup, and takes one file, so
 * this writes every CA trusted at this moment (the caller's own and each
 * provider's, see {@link trustEnv}) to a bundle and names it. The bundle is
 * removed when the scope closes: call this in the child's own scope.
 *
 * Empty outside `alchemy dev` and the test runner, and while no provider's CA
 * exists yet: the caller's own already reaches the process, and Node warns
 * about an empty or missing file on every start. Spread it before a
 * command's own `env`, which wins.
 */
export const nodeEnv = Effect.fn("DevTrust.nodeEnv")(function* () {
  // The process's own variables, not `Config`: they are what a child inherits
  // (a `.env` file's NODE_EXTRA_CA_CERTS never reaches it), as with the trace
  // parent and the log format.
  // oxlint-disable-next-line node/no-process-env, effecttsgo/process-env-in-effect -- reads what child processes inherit, not configuration
  const trust = yield* Effect.sync(() => process.env[DEV_CA_CERTS_ENV]);
  return yield* bundleEnv(trust);
});

const bundleEnv = Effect.fn("DevTrust.bundleEnv")(function* (trust: string | undefined) {
  if (!trust) return {};
  // Without a provider's CA there is nothing to add to the caller's, which the
  // process inherits as it is.
  const contributed = yield* Effect.sync(() => trustedCertificates({ [DEV_CA_CERTS_ENV]: trust }));
  if (contributed.length === 0) return {};
  // The caller's NODE_EXTRA_CA_CERTS, as a child inherits it.
  // oxlint-disable-next-line node/no-process-env, effecttsgo/process-env-in-effect -- reads what child processes inherit, not configuration
  const caller = yield* Effect.sync(() => process.env.NODE_EXTRA_CA_CERTS);
  const certificates = yield* Effect.sync(() =>
    trustedCertificates({ NODE_EXTRA_CA_CERTS: caller, [DEV_CA_CERTS_ENV]: trust }),
  );
  // Trust is best effort: a child without the bundle is better than no child.
  return yield* writeBundle(certificates).pipe(
    Effect.map((bundle): Record<string, string> => ({ NODE_EXTRA_CA_CERTS: bundle })),
    Effect.catch((error) =>
      Effect.logWarning(`Could not write the dev trust bundle: ${error.message}`).pipe(
        Effect.as<Record<string, string>>({}),
      ),
    ),
  );
});
