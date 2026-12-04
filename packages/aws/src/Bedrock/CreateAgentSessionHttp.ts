import { Credentials } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as AWSBindings from "../AWSBindings.ts";
import type { Runtime } from "../BedrockAgentCore/Runtime.ts";
import { AWSEnvironment } from "../Environment.ts";
import { Role } from "../IAM/Role.ts";
import { partitionOf } from "../Partition.ts";
import {
  CreateAgentSession,
  ManagedAgentsError,
  type AgentSessionClient,
  type ManagedAgent,
  type ManagedAgentEvent,
} from "./CreateAgentSession.ts";

const TAG = "AWS.Bedrock.CreateAgentSession";

/** The preview's version headers. Every request carries both. */
const HEADERS = {
  "anthropic-version": "2023-06-01",
  "anthropic-beta": "managed-agents-2026-04-01",
};

const currentEnv = AWSEnvironment.current as unknown as Effect.Effect<{
  accountId: string;
  region: string;
}>;

interface Page<A> {
  readonly data?: ReadonlyArray<A>;
  readonly next_page?: string | null;
}

/** What one signed request gives back. */
interface Sent {
  readonly status: number;
  readonly retry: boolean;
  readonly json: unknown;
}

const failure = (sent: Sent): ManagedAgentsError => {
  const error = (sent.json as { error?: { type?: unknown; message?: unknown } } | undefined)?.error;
  return new ManagedAgentsError({
    status: sent.status,
    type: typeof error?.type === "string" ? error.type : "unknown_error",
    message: typeof error?.message === "string" ? error.message : `HTTP ${sent.status}`,
    retryable: sent.retry,
  });
};

const transport = (cause: unknown) =>
  new ManagedAgentsError({
    status: 0,
    type: "transport_error",
    message: String((cause as { message?: unknown })?.message ?? cause),
    retryable: false,
  });

/**
 * The API over the host's credentials: every request is SigV4-signed for
 * `bedrock` in the host's region.
 */
const api = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const region = yield* Region;
  const http = yield* HttpClient.HttpClient;

  const signed = Effect.fn(function* (method: string, path: string, body?: string) {
    const key = yield* credentials;
    const name = yield* region;
    const request = yield* SigV4.sign({
      method,
      url: `https://bedrock.${name}.amazonaws.com/anthropic/v1/${path}`,
      headers: {
        ...HEADERS,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body }),
      accessKeyId: Redacted.value(key.accessKeyId),
      secretAccessKey: key.secretAccessKey,
      sessionToken: key.sessionToken,
      service: "bedrock",
      region: name,
    });
    const base = HttpClientRequest.make(method as "GET")(request.url).pipe(
      HttpClientRequest.setHeaders(request.headers),
    );
    return yield* http.execute(body === undefined ? base : HttpClientRequest.bodyText(base, body));
  });

  /** One request, retried while the service says the same request may be sent again. */
  const call = (
    method: string,
    path: string,
    body?: unknown,
  ): Effect.Effect<Sent, ManagedAgentsError> =>
    Effect.gen(function* () {
      const response = yield* signed(
        method,
        path,
        body === undefined ? undefined : JSON.stringify(body),
      );
      const text = yield* response.text;
      const sent: Sent = {
        status: response.status,
        // A create or a send may already be stored: only what the service marks is sent again.
        retry: response.headers["x-should-retry"] === "true" || response.status === 429,
        json: text === "" ? undefined : JSON.parse(text),
      };
      return sent;
    }).pipe(
      Effect.mapError(transport),
      Effect.flatMap((sent) => (sent.retry ? Effect.fail(failure(sent)) : Effect.succeed(sent))),
      Effect.retry({
        while: (error) => error.retryable,
        schedule: Schedule.exponential("1 second"),
        times: 5,
      }),
    );

  const ok = (method: string, path: string, body?: unknown) =>
    Effect.flatMap(call(method, path, body), (sent) =>
      sent.status >= 200 && sent.status < 300
        ? Effect.succeed(sent.json)
        : Effect.fail(failure(sent)),
    );

  /** Every item of a paged list. */
  const pages = <A>(path: string): Stream.Stream<A, ManagedAgentsError> =>
    Stream.paginate(undefined as string | undefined, (page) =>
      Effect.map(
        ok(
          "GET",
          `${path}${path.includes("?") ? "&" : "?"}limit=100${page ? `&page=${encodeURIComponent(page)}` : ""}`,
        ),
        (json) => {
          const { data, next_page } = (json ?? {}) as Page<A>;
          return [
            data ?? [],
            next_page ? Option.some<string | undefined>(next_page) : Option.none(),
          ] as const;
        },
      ),
    );

  return { signed, call, ok, pages };
});

export const CreateAgentSessionHttp = Layer.effect(
  CreateAgentSession,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const client = yield* AWSBindings.withCredentials(api);
    // Only a deploy declares the session role; a running host reads its ARN.
    const IamRole = globalThis.__ALCHEMY_RUNTIME__ ? undefined : yield* Role;

    return Effect.fn(TAG)(function* (runtime: Runtime) {
      const key = `BEDROCK_AGENT_SESSION_${runtime.LogicalId}`;
      let roleArn: Output.Output<string> = Output.asOutput("") as Output.Output<string>;

      const host = globalThis.__ALCHEMY_RUNTIME__ ? undefined : yield* Binding.Host;
      if (host !== undefined && IamRole !== undefined) {
        const { accountId, region } = yield* currentEnv;
        const partition = partitionOf(region);
        const bedrock = `arn:${partition}:bedrock:${region}:${accountId}`;
        // Bedrock assumes this role for sessions in this account only, and
        // only roles carrying the tag.
        const role = yield* IamRole(`${host.LogicalId}${runtime.LogicalId}AgentSession`, {
          assumeRolePolicyDocument: {
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Principal: { Service: "bedrock.amazonaws.com" },
                Action: ["sts:AssumeRole"],
                Condition: {
                  StringEquals: { "aws:SourceAccount": accountId },
                  ArnLike: { "aws:SourceArn": `${bedrock}:project/*/anthropic-session/*` },
                },
              },
            ],
          },
          inlinePolicies: {
            session: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
                  Resource: [
                    `${bedrock}:inference-profile/*.anthropic.*`,
                    `arn:${partition}:bedrock:*::foundation-model/anthropic.*`,
                    `${bedrock}:project/*`,
                  ],
                },
                {
                  Effect: "Allow",
                  Action: [
                    "bedrock-agentcore:InvokeAgentRuntime",
                    "bedrock-agentcore:StopRuntimeSession",
                    "bedrock-agentcore:GetAgentRuntime",
                  ],
                  Resource: [
                    runtime.agentRuntimeArn,
                    Output.interpolate`${runtime.agentRuntimeArn}/runtime-endpoint/*`,
                  ],
                },
              ],
            },
          },
          tags: { ManagedAgentsExecutionRole: "enabled" },
        });
        roleArn = role.roleArn as Output.Output<string>;

        yield* bind`${TAG}(${runtime})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["bedrock:*Anthropic*"],
              Resource: [`${bedrock}:project/*`],
            },
            // A caller must never stand in for a session's tool runner.
            {
              Effect: "Deny",
              Action: ["bedrock:CreateAnthropicSessionConnection"],
              Resource: ["*"],
            },
            {
              Effect: "Allow",
              Action: ["bedrock:CreateAnthropicAgent", "bedrock:UpdateAnthropicAgent"],
              Resource: [`${bedrock}:inference-profile/*.anthropic.*`],
            },
            {
              Effect: "Allow",
              Action: ["bedrock:CreateAnthropicSession"],
              Resource: [runtime.agentRuntimeArn],
            },
            {
              Effect: "Allow",
              Action: ["iam:PassRole"],
              Resource: [role.roleArn],
              Condition: { StringEquals: { "iam:PassedToService": "bedrock.amazonaws.com" } },
            },
          ],
        });
      }

      const RoleArn = yield* Output.named(roleArn, `${key}_ROLE`);
      const RuntimeArn = yield* runtime.agentRuntimeArn;

      const agents = Effect.fn(`${TAG}.agent`)(function* (agent: ManagedAgent) {
        const wanted = {
          ...agent,
          execution_identity: { type: "aws_role", role_arn: yield* RoleArn },
        };
        const found = yield* client.pages<Record<string, unknown> & { id: string }>("agents").pipe(
          Stream.filter((existing) => existing.name === agent.name),
          Stream.runHead,
        );
        if (found._tag === "None") {
          return ((yield* client.ok("POST", "agents", wanted)) as { id: string }).id;
        }
        // An agent outlives the stack that made it: one found by name may
        // hold a role or a configuration this deploy has replaced.
        const same = (name: keyof typeof wanted) =>
          JSON.stringify(found.value[name] ?? null) === JSON.stringify(wanted[name] ?? null);
        const role = (found.value.execution_identity as { role_arn?: string } | undefined)
          ?.role_arn;
        if (role !== wanted.execution_identity.role_arn || !same("system") || !same("tools")) {
          yield* client.ok("POST", `agents/${found.value.id}`, {
            ...wanted,
            version: found.value.version,
          });
        }
        return found.value.id;
      });

      const session: AgentSessionClient = {
        agent: agents,
        create: Effect.fn(`${TAG}.create`)(function* (options) {
          const created = (yield* client.ok("POST", "sessions", {
            agent: options.agent,
            environment_id: yield* RuntimeArn,
            ...(options.title === undefined ? {} : { title: options.title }),
            ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
          })) as { id: string };
          return created.id;
        }),
        find: Effect.fn(`${TAG}.find`)(function* (options) {
          const found = yield* client
            .pages<{ id: string; title?: string | null }>(
              options.agent === undefined
                ? "sessions"
                : `sessions?agent_id=${encodeURIComponent(options.agent)}`,
            )
            .pipe(
              Stream.filter((existing) => existing.title === options.title),
              Stream.runHead,
            );
          return found._tag === "Some" ? found.value.id : undefined;
        }),
        status: Effect.fn(`${TAG}.status`)(function* (id) {
          const sent = yield* client.call("GET", `sessions/${id}`);
          if (sent.status === 404) return undefined;
          if (sent.status >= 300) return yield* Effect.fail(failure(sent));
          return (sent.json as { status: string }).status;
        }),
        send: Effect.fn(`${TAG}.send`)(function* (id, events) {
          const stored = (yield* client.ok("POST", `sessions/${id}/events`, { events })) as
            | { data?: ReadonlyArray<ManagedAgentEvent> }
            | undefined;
          return stored?.data ?? [];
        }),
        list: (id) => client.pages<ManagedAgentEvent>(`sessions/${id}/events`),
        follow: (id) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const response = yield* Effect.mapError(
                client.signed("GET", `sessions/${id}/events/stream`),
                transport,
              );
              if (response.status >= 300) {
                const text = yield* Effect.mapError(response.text, transport);
                return Stream.fail(
                  failure({
                    status: response.status,
                    retry: false,
                    json: JSON.parse(text || "{}"),
                  }),
                );
              }
              return response.stream.pipe(
                Stream.mapError(transport),
                Stream.decodeText(),
                Stream.splitLines,
                // One JSON event per `data:` line; `:` lines are keepalives.
                Stream.filter((line) => line.startsWith("data:")),
                Stream.map((line) => JSON.parse(line.slice(5)) as ManagedAgentEvent),
              );
            }),
          ),
        delete: Effect.fn(`${TAG}.delete`)(function* (id) {
          const sent = yield* client.call("DELETE", `sessions/${id}`);
          if (sent.status === 404 || sent.status < 300) return;
          return yield* Effect.fail(failure(sent));
        }),
      };
      return session;
    }) as (runtime: Runtime) => Effect.Effect<AgentSessionClient>;
  }),
);
