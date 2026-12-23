import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import type { Providers } from "./Providers.ts";

export class EndpointNotReachable extends Data.TaggedError("EndpointNotReachable")<{
  readonly message: string;
}> {}

export interface PublicEndpointProps {
  /** The Convex API's URL. */
  url: string;
  /** The HTTP actions' URL. */
  siteUrl: string;
  /** The address both hosts must resolve to. */
  publicIp: string;
  /** The log group Caddy reports certificate problems to. */
  logGroupName: string;
  /** What serves the hosts now. A change checks them again. */
  revision: string;
}

export interface PublicEndpointAttributes {
  /** The Convex API's URL, once it answers. */
  url: string;
  /** The HTTP actions' URL, once it answers. */
  siteUrl: string;
}

export type PublicEndpoint = Resource<
  "Convex.PublicEndpoint",
  PublicEndpointProps,
  PublicEndpointAttributes,
  never,
  Providers
>;

/**
 * Waits until a `Convex.Backend` on EC2 answers over HTTPS on both hosts. ECS
 * reports the containers as running before Caddy has its certificates, and
 * whatever uses the backend's URL needs them. It creates nothing in AWS.
 *
 * @internal
 *
 * @resource
 * @product PublicEndpoint
 */
export const PublicEndpoint = Resource<PublicEndpoint>("Convex.PublicEndpoint");

export const PublicEndpointProvider = () =>
  Provider.succeed(PublicEndpoint, {
    read: Effect.fn(function* ({ output }) {
      return output;
    }),
    list: () => Effect.succeed([]),
    reconcile: Effect.fn(function* ({ news, session }) {
      const http = yield* HttpClient.HttpClient;
      const answers = (url: string, ok: (status: number) => boolean) =>
        http.get(url).pipe(
          Effect.timeout("10 seconds"),
          Effect.flatMap(({ status }) =>
            ok(status) ? Effect.void : Effect.fail(`it answered with status ${status}`),
          ),
          Effect.mapError((error) => (typeof error === "string" ? error : error.message)),
          // Caddy waits a minute before its second try at a certificate.
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 60 }),
          Effect.timeoutOrElse({
            duration: "5 minutes",
            orElse: () => Effect.fail("it didn't answer in time"),
          }),
          Effect.mapError(
            (reason) =>
              new EndpointNotReachable({
                message: `${url} isn't serving: ${reason}. Check that its host has an A record for ${news.publicIp} and no AAAA record, and look for certificate errors in the CloudWatch log group ${news.logGroupName}. A 429 there is Let's Encrypt's weekly limit, and setting \`compute.email\` lets Caddy use ZeroSSL instead. If the instance or its address was changed outside Alchemy, run \`alchemy drift --repair\`.`,
              }),
          ),
        );
      yield* session.note(`Waiting for ${news.url} to serve HTTPS...`);
      yield* Effect.all(
        [
          answers(`${news.url}/version`, (status) => status === 200),
          // The site answers 404 until an app defines HTTP routes.
          answers(news.siteUrl, (status) => status < 500),
        ],
        { concurrency: "unbounded" },
      );
      return { url: news.url, siteUrl: news.siteUrl };
    }),
    delete: () => Effect.void,
  });
