import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:containers", "live"];

const IMAGE = "traefik/whoami:v1.10";

const waitUntilGone = (appId: string) =>
  containers.getLogForwardingConfiguration({ appId }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag(["LogForwardingConfigurationNotFound", "NotFound"], () =>
      Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a log forwarding configuration",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Bunny.Containers.Application("Logged", {
            image: IMAGE,
            deploy: false,
          });
          return yield* Bunny.Containers.LogForwarding("Logs", {
            application: app.applicationId,
            endpoint: "logs.example.com",
            port: 514,
          });
        }),
      );
      expect(created.logForwardingId).toEqual(expect.any(String));
      expect(created.protocol).toEqual("udp");
      expect(created.format).toEqual("rfc5424");
      expect(created.enabled).toEqual(true);
      expect(Redacted.value(created.token)).toEqual("");

      const fetched = yield* containers.getLogForwardingConfiguration({
        appId: created.application,
      });
      expect(fetched.id).toEqual(created.logForwardingId);
      expect(fetched.endpoint).toEqual("logs.example.com");
      expect(fetched.port).toEqual(514);
      expect(fetched.type).toEqual("SyslogUdp");
      expect(fetched.format).toEqual("SyslogRfc5424");

      // Every setting changes in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Bunny.Containers.Application("Logged", {
            image: IMAGE,
            deploy: false,
          });
          return yield* Bunny.Containers.LogForwarding("Logs", {
            application: app.applicationId,
            endpoint: "syslog.example.com",
            port: 6514,
            protocol: "tcp",
            format: "rfc3164",
            token: Redacted.make("s3cret-token"),
            enabled: false,
          });
        }),
      );
      expect(updated.logForwardingId).toEqual(created.logForwardingId);
      expect(updated.application).toEqual(created.application);
      expect(Redacted.value(updated.token)).toEqual("s3cret-token");

      const refetched = yield* containers.getLogForwardingConfiguration({
        appId: created.application,
      });
      expect(refetched.endpoint).toEqual("syslog.example.com");
      expect(refetched.port).toEqual(6514);
      expect(refetched.type).toEqual("SyslogTcp");
      expect(refetched.format).toEqual("SyslogRfc3164");
      expect(refetched.enabled).toEqual(false);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const app = yield* Bunny.Containers.Application("Logged", {
            image: IMAGE,
            deploy: false,
          });
          return yield* Bunny.Containers.LogForwarding("Logs", {
            application: app.applicationId,
            endpoint: "syslog.example.com",
            port: 6514,
            protocol: "tcp",
            format: "rfc3164",
            token: Redacted.make("s3cret-token"),
            enabled: false,
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // bunny.net keeps a configuration when its application is deleted;
      // the stack deletes it itself.
      yield* stack.destroy();
      expect(yield* waitUntilGone(created.application)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the application changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const one = yield* Bunny.Containers.Application("One", { image: IMAGE, deploy: false });
          yield* Bunny.Containers.Application("Two", { image: IMAGE, deploy: false });
          return yield* Bunny.Containers.LogForwarding("Logs", {
            application: one.applicationId,
            endpoint: "logs.example.com",
            port: 514,
          });
        }),
      );
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          yield* Bunny.Containers.Application("One", { image: IMAGE, deploy: false });
          const two = yield* Bunny.Containers.Application("Two", { image: IMAGE, deploy: false });
          return yield* Bunny.Containers.LogForwarding("Logs", {
            application: two.applicationId,
            endpoint: "logs.example.com",
            port: 514,
          });
        }),
      );
      expect(second.application).not.toEqual(first.application);
      expect(second.logForwardingId).not.toEqual(first.logForwardingId);
      expect(yield* waitUntilGone(first.application)).toEqual("gone");
      const moved = yield* containers.getLogForwardingConfiguration({ appId: second.application });
      expect(moved.id).toEqual(second.logForwardingId);

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.application)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
