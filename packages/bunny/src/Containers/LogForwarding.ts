import * as containers from "@distilled.cloud/bunny/containers";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a log forwarding configuration without the members every one has. */
export class LogForwardingUnexpectedResponse extends Data.TaggedError(
  "LogForwardingUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/** Transport the logs are sent over. */
export type LogForwardingProtocol = "udp" | "tcp";

/** Syslog message format. */
export type LogForwardingFormat = "rfc5424" | "rfc3164";

export interface LogForwardingProps {
  /**
   * Id of the Magic Containers application whose logs are forwarded. An
   * application has at most one log forwarding configuration.
   *
   * Changing it replaces the configuration.
   */
  application: string;
  /** Host name or IP address of the Syslog server. */
  endpoint: string;
  /** Port of the Syslog server. It must be reachable from the internet. */
  port: number;
  /**
   * Transport the logs are sent over. UDP is unencrypted and loses a message
   * when a packet is lost.
   * @default "udp"
   */
  protocol?: LogForwardingProtocol;
  /**
   * Syslog message format.
   * @default "rfc5424"
   */
  format?: LogForwardingFormat;
  /**
   * Token sent as a field of every Syslog message, so the receiver can tell
   * the logs are yours.
   * @default no token
   */
  token?: Redacted.Redacted<string>;
  /**
   * Whether logs are forwarded. `false` keeps the configuration and pauses
   * forwarding.
   * @default true
   */
  enabled?: boolean;
}

export interface LogForwardingAttributes {
  /** Id of the log forwarding configuration. */
  logForwardingId: string;
  /** Id of the application whose logs are forwarded. */
  application: string;
  /** Host name or IP address of the Syslog server. */
  endpoint: string;
  /** Port of the Syslog server. */
  port: number;
  /** Transport the logs are sent over. */
  protocol: LogForwardingProtocol;
  /** Syslog message format. */
  format: LogForwardingFormat;
  /** Token sent with every Syslog message; empty when there is none. */
  token: Redacted.Redacted<string>;
  /** Whether logs are forwarded. */
  enabled: boolean;
}

/**
 * Props for {@link LogForwarding.lookup}: find the log forwarding
 * configuration of an application.
 */
export interface LogForwardingLookup {
  /** Id of the application. */
  application: string;
}

export type LogForwarding = Resource<
  "Bunny.Containers.LogForwarding",
  LogForwardingProps,
  LogForwardingAttributes,
  never,
  Providers,
  LogForwardingLookup
>;

/**
 * Forwards the logs of a Magic Containers application to a Syslog server in
 * real time, over UDP or TCP, as RFC 5424 or RFC 3164 messages. An
 * application has one log forwarding configuration.
 *
 * :::caution
 * Changing `application` replaces the configuration: forwarding starts on
 * the new application and stops on the old one.
 * :::
 * @see https://docs.bunny.net/docs/magic-containers/log-forwarding
 *
 * ### Forwarding an application's logs
 * **Example:** Send logs to a Syslog server over UDP
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 * });
 *
 * const logs = yield* Bunny.Containers.LogForwarding("ApiLogs", {
 *   application: api.applicationId,
 *   endpoint: "logs.example.com",
 *   port: 514,
 * });
 * ```
 *
 * **Example:** TCP with a token and the RFC 3164 format
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 * });
 *
 * const logs = yield* Bunny.Containers.LogForwarding("ApiLogs", {
 *   application: api.applicationId,
 *   endpoint: "logs.example.com",
 *   port: 6514,
 *   protocol: "tcp",
 *   format: "rfc3164",
 *   token: yield* Config.Redacted("SYSLOG_TOKEN"),
 * });
 * ```
 *
 * ### Pausing forwarding
 * **Example:** Keep the configuration, stop sending logs
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 * });
 *
 * const logs = yield* Bunny.Containers.LogForwarding("ApiLogs", {
 *   application: api.applicationId,
 *   endpoint: "logs.example.com",
 *   port: 514,
 *   enabled: false,
 * });
 * ```
 *
 * @resource
 * @product Magic Containers
 */
export const LogForwarding = Resource<LogForwarding>("Bunny.Containers.LogForwarding");

const protocolOf = (type: string | undefined): LogForwardingProtocol =>
  type === "SyslogTcp" ? "tcp" : "udp";

const formatOf = (format: string | undefined): LogForwardingFormat =>
  format === "SyslogRfc3164" ? "rfc3164" : "rfc5424";

export const LogForwardingProvider = () =>
  Provider.effect(
    LogForwarding,
    Effect.gen(function* () {
      const create = yield* containers.createLogForwardingConfiguration;
      const get = yield* containers.getLogForwardingConfiguration;
      const update = yield* containers.updateLogForwardingConfiguration;
      const del = yield* containers.deleteLogForwardingConfiguration;
      const list = yield* containers.listLogForwardingConfigurations;
      const listApplications = yield* containers.listApplications;

      const toAttrs = Effect.fn(function* (config: containers.LogForwardingConfiguration) {
        if (!config.id || !config.app || !config.endpoint || config.port === undefined) {
          return yield* new LogForwardingUnexpectedResponse({
            message: `bunny.net log forwarding configuration "${config.id ?? config.app}" is missing its id, application, endpoint or port`,
          });
        }
        return {
          logForwardingId: config.id,
          application: config.app,
          endpoint: config.endpoint,
          port: config.port,
          protocol: protocolOf(config.type),
          format: formatOf(config.format),
          token: config.token ?? Redacted.make(""),
          enabled: config.enabled ?? false,
        } satisfies LogForwardingAttributes;
      });

      const observe = (application: string) =>
        get({ appId: application }).pipe(
          Effect.catchTag(
            ["LogForwardingConfigurationNotFound", "NotFound"],
            () => Effect.undefined,
          ),
        );

      return {
        stables: ["logForwardingId", "application"],

        // A configuration is addressed by its application: delete it while
        // the application is still there.
        nuke: { dependsOn: ["Bunny.Containers.Application"] },

        // bunny.net keeps a configuration after its application is deleted,
        // so the application's own cleanup does not cover it. Ours are the
        // ones of an application Alchemy named, and the ones left behind by
        // an application that no longer exists.
        list: Effect.fn(function* () {
          const configs = yield* list({});
          const applications = yield* listApplications.items({}).pipe(Stream.runCollect);
          const names = new Map([...applications].map((app) => [app.id, app.name]));
          const ours = configs.filter(
            (config) =>
              config.app !== undefined &&
              (!names.has(config.app) || looksAlchemyNamed(names.get(config.app))),
          );
          return yield* Effect.forEach(ours, toAttrs);
        }),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.application !== output.application) return { action: "replace" } as const;
          return undefined;
        }),

        // Owned through its application: identity is the application id.
        read: Effect.fn(function* ({ olds, output }) {
          const application = output?.application ?? olds?.application;
          if (application === undefined) return undefined;
          const config = yield* observe(application);
          return config ? yield* toAttrs(config) : undefined;
        }),

        reconcile: Effect.fn(function* ({ news }) {
          const desired = {
            app: news.application,
            endpoint: news.endpoint,
            port: news.port,
            type: news.protocol === "tcp" ? "SyslogTcp" : "SyslogUdp",
            format: news.format === "rfc3164" ? "SyslogRfc3164" : "SyslogRfc5424",
            token: news.token ?? Redacted.make(""),
            enabled: news.enabled ?? true,
          };

          // Observe, then ensure. `AlreadyExists` after a miss is a race
          // with a peer reconcile; read it back.
          const observed = yield* observe(news.application);
          const config =
            observed ??
            (yield* create(desired).pipe(
              Effect.catchTag("LogForwardingConfigurationAlreadyExists", () =>
                observe(news.application),
              ),
            ));
          if (!config) {
            return yield* new LogForwardingUnexpectedResponse({
              message: `bunny.net reports a log forwarding configuration for application "${news.application}" that it does not return`,
            });
          }

          // Sync against what the configuration has now; the token is
          // returned, so it is compared like any other setting.
          const inSync =
            config.endpoint === desired.endpoint &&
            config.port === desired.port &&
            config.type === desired.type &&
            config.format === desired.format &&
            config.enabled === desired.enabled &&
            reveal(config.token ?? "") === reveal(desired.token);
          if (inSync) return yield* toAttrs(config);

          const updated = yield* update({ appId: news.application, ...desired });
          return yield* toAttrs(updated);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ appId: output.application }).pipe(
            Effect.catchTag(["LogForwardingConfigurationNotFound", "NotFound"], () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ application }) {
          const config = yield* observe(application);
          return config ? yield* toAttrs(config) : undefined;
        }),
      };
    }),
  );
