/**
 * Shared scaffolding for Fly SecretKey HTTP bindings.
 *
 * NOT exported from `index.ts`.
 */
import { Credentials } from "@distilled.cloud/fly-io";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import { type SecretAuth, makeKmsAuth } from "./SecretHttp.ts";
import type { SecretKey } from "./SecretKey.ts";

export const bytesToBase64 = (bytes: Uint8Array | ArrayLike<number>): string =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes)).toString("base64");

export const base64ToBytes = (value: string | undefined): Uint8Array =>
  Uint8Array.from(Buffer.from(value ?? "", "base64"));

/**
 * KMS bindings authenticate over `/.fly/api` at runtime and never bind
 * `FLY_API_TOKEN` onto the host or require it when building their layer.
 */
export const makeHttpSecretKeyBinding = <Client>(options: {
  makeClient: (
    auth: SecretAuth,
    appName: Effect.Effect<string>,
    secretName: Effect.Effect<string>,
  ) => Client;
}) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const ambientCreds = yield* Effect.serviceOption(Credentials);
    const ambient = Option.isSome(ambientCreds)
      ? Context.make(HttpClient.HttpClient, http).pipe(Context.add(Credentials, ambientCreds.value))
      : Context.make(HttpClient.HttpClient, http);
    const auth = makeKmsAuth(ambient);

    return Effect.fn(function* (resource: SecretKey) {
      const appName = yield* resource.appName;
      const secretName = yield* resource.name;
      return options.makeClient(auth, appName, secretName);
    });
  });
