import * as Anthropic from "@distilled.cloud/anthropic/Credentials";
import * as Agents from "@distilled.cloud/anthropic/unstable/beta_agents";
import * as Sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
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
import * as Stream from "effect/Stream";
import * as AWSBindings from "../AWSBindings.ts";
import type { Runtime } from "../BedrockAgentCore/Runtime.ts";
import { AWSEnvironment } from "../Environment.ts";
import { Role } from "../IAM/Role.ts";
import { partitionOf } from "../Partition.ts";
import {
  AgentSessionStreamError,
  CreateAgentSession,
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

/** The beta every operation names. */
const BETA = [HEADERS["anthropic-beta"]];

const currentEnv = AWSEnvironment.current as unknown as Effect.Effect<{
  accountId: string;
  region: string;
}>;

const transport = (cause: unknown) =>
  new AgentSessionStreamError({
    status: 0,
    message: String((cause as { message?: unknown })?.message ?? cause),
  });

/** What the generated operations run with. */
type Api = Anthropic.Credentials | HttpClient.HttpClient;

/**
 * The API over the host's credentials. The operations are distilled's own
 * for Claude Managed Agents; on Bedrock every request is SigV4-signed for
 * `bedrock` in the host's region, in place of an API key.
 */
const api = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const region = yield* Region;
  const http = yield* HttpClient.HttpClient;

  const signed = Effect.fn(function* (
    method: string,
    url: string,
    headers: Readonly<Record<string, string>>,
    body?: string,
  ) {
    // The host's own credentials may be read over HTTP (a task role's are):
    // that request goes out as it is, never through the signing client.
    const key = yield* Effect.provideService(credentials, HttpClient.HttpClient, http);
    const name = yield* region;
    const request = yield* SigV4.sign({
      method,
      url,
      headers: { ...headers },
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
    return body === undefined
      ? base
      : HttpClientRequest.bodyText(base, body, headers["content-type"] ?? "application/json");
  });

  /** The same client, signing each request as it leaves. */
  const signing = HttpClient.mapRequestEffect(http, (request) => {
    const url = request.pipe(HttpClientRequest.toUrl, Option.getOrUndefined);
    // The key header is the Claude API's own: Bedrock takes a signature.
    const { "x-api-key": _key, ...headers } = request.headers as Record<string, string>;
    const body =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : undefined;
    // A host that cannot read its own role's credentials cannot go on.
    return Effect.orDie(signed(request.method, url?.toString() ?? request.url, headers, body));
  });

  const config = region.pipe(
    Effect.map((name) => ({
      // Never sent: the signature stands in for it.
      apiKey: Redacted.make("sigv4"),
      apiBaseUrl: `https://bedrock.${name}.amazonaws.com/anthropic`,
      version: HEADERS["anthropic-version"],
    })),
    Effect.orDie,
  );

  /** Run one of the generated operations as the host. */
  const run = <A, E>(effect: Effect.Effect<A, E, Api>): Effect.Effect<A, E> =>
    effect.pipe(
      Effect.provideService(HttpClient.HttpClient, signing),
      Effect.provideService(Anthropic.Credentials, config),
    );

  /** Every item of one of the generated lists, as the host. */
  const items = <A, E>(stream: Stream.Stream<A, E, Api>): Stream.Stream<A, E> =>
    stream.pipe(
      Stream.provideService(HttpClient.HttpClient, signing),
      Stream.provideService(Anthropic.Credentials, config),
    );

  /** A session's event stream: one request the generated operations do not model. */
  const follow = Effect.fn(function* (id: string) {
    const name = yield* region;
    const request = yield* signed(
      "GET",
      `https://bedrock.${name}.amazonaws.com/anthropic/v1/sessions/${id}/events/stream`,
      HEADERS,
    );
    return yield* http.execute(request);
  });

  return { run, items, follow };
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
          name: agent.name,
          model: agent.model,
          ...(agent.system === undefined ? {} : { system: agent.system }),
          // Tool entries are passed through as the API takes them.
          ...(agent.tools === undefined ? {} : { tools: agent.tools as never }),
          ...(agent.metadata === undefined ? {} : { metadata: { ...agent.metadata } }),
          execution_identity: { type: "aws_role" as const, role_arn: yield* RoleArn },
        };
        const found = yield* client.items(Agents.listAgents.items({ anthropicBeta: BETA })).pipe(
          Stream.filter((existing) => existing.name === agent.name),
          Stream.runHead,
        );
        if (found._tag === "None") {
          const created = yield* client.run(Agents.createAgent({ anthropicBeta: BETA, ...wanted }));
          return created.id;
        }
        // An agent outlives the stack that made it: one found by name may
        // hold a role or a configuration this deploy has replaced.
        const held = found.value as unknown as Record<string, unknown>;
        const same = (name: "system" | "tools") =>
          JSON.stringify(held[name] ?? null) === JSON.stringify(wanted[name] ?? null);
        const role = (held.execution_identity as { role_arn?: string } | undefined)?.role_arn;
        if (role !== wanted.execution_identity.role_arn || !same("system") || !same("tools")) {
          yield* client.run(
            Agents.updateAgent({
              anthropicBeta: BETA,
              agent_id: found.value.id,
              version: found.value.version,
              ...wanted,
            }),
          );
        }
        return found.value.id;
      });

      const session: AgentSessionClient = {
        agent: agents,
        create: Effect.fn(`${TAG}.create`)(function* (options) {
          const created = yield* client.run(
            Sessions.createSession({
              anthropicBeta: BETA,
              agent: options.agent,
              environment_id: yield* RuntimeArn,
              ...(options.title === undefined ? {} : { title: options.title }),
              ...(options.metadata === undefined ? {} : { metadata: { ...options.metadata } }),
            }),
          );
          return created.id;
        }),
        find: Effect.fn(`${TAG}.find`)(function* (options) {
          const found = yield* client
            .items(
              Sessions.listSessions.items({
                anthropicBeta: BETA,
                ...(options.agent === undefined ? {} : { agent_id: options.agent }),
              }),
            )
            .pipe(
              Stream.filter((existing) => existing.title === options.title),
              Stream.runHead,
            );
          return found._tag === "Some" ? found.value.id : undefined;
        }),
        status: (id) =>
          client.run(Sessions.getSession({ anthropicBeta: BETA, session_id: id })).pipe(
            Effect.map((found): string | undefined => found.status),
            Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
          ),
        send: Effect.fn(`${TAG}.send`)(function* (id, events) {
          const stored = yield* client.run(
            Sessions.sendSessionEvents({
              anthropicBeta: BETA,
              session_id: id,
              // Events are passed through as the API takes them.
              events: events as never,
            }),
          );
          return (stored.data ?? []) as unknown as ReadonlyArray<ManagedAgentEvent>;
        }),
        list: (id) =>
          client
            .items(
              Sessions.listSessionEvents.items({ anthropicBeta: BETA, session_id: id, limit: 100 }),
            )
            .pipe(Stream.map((event) => event as unknown as ManagedAgentEvent)),
        follow: (id) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const response = yield* client.follow(id);
              if (response.status >= 300) {
                const text = yield* response.text;
                return Stream.fail(
                  new AgentSessionStreamError({ status: response.status, message: text }),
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
            }).pipe(Effect.mapError(transport)),
          ),
        delete: (id) =>
          client.run(Sessions.deleteSession({ anthropicBeta: BETA, session_id: id })).pipe(
            Effect.asVoid,
            Effect.catchTag("NotFound", () => Effect.void),
          ),
      };
      return session;
    }) as (runtime: Runtime) => Effect.Effect<AgentSessionClient>;
  }),
);
