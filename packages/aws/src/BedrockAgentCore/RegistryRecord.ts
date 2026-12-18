import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  redact,
  retryWhileConflict,
  unredact,
} from "./internal.ts";

export interface RegistryRecordProps {
  /**
   * The id of the registry the record belongs to. Changing it replaces the
   * record.
   */
  registryId: string;
  /**
   * Name of the record. If omitted, a deterministic physical name is
   * generated. Changing it replaces the record.
   */
  name?: string;
  /**
   * A description of what the record lists.
   */
  description?: string;
  /**
   * What the record lists: an MCP server (`MCP`), an agent that speaks
   * A2A (`A2A`), agent skills (`AGENT_SKILLS`), or anything else
   * (`CUSTOM`). Changing it replaces the record.
   */
  descriptorType: control.DescriptorType;
  /**
   * The description of the thing itself, passed through to the AgentCore
   * API unchanged: `{ mcp: { server, tools } }`, `{ a2a: { agentCard } }`,
   * `{ agentSkills: … }` or `{ custom: { inlineContent } }`. Changing it
   * replaces the record.
   */
  descriptors: control.Descriptors;
  /**
   * The version of the record, as its readers see it.
   */
  recordVersion?: string;
  /**
   * Whether the record is submitted for approval once it is stored. A
   * record is a draft, which readers of the registry do not see, until it
   * is approved.
   * @default false
   */
  submit?: boolean;
}

export interface RegistryRecord extends Resource<
  "AWS.BedrockAgentCore.RegistryRecord",
  RegistryRecordProps,
  {
    /**
     * The unique identifier of the record.
     */
    recordId: string;
    /**
     * The ARN of the record.
     */
    recordArn: string;
    /**
     * The id of the registry the record belongs to.
     */
    registryId: string;
    /**
     * Name of the record.
     */
    name: string;
    /**
     * Where the record stands (e.g. `DRAFT`, `PENDING_APPROVAL`, `APPROVED`).
     */
    status: string;
  },
  never,
  undefined,
  RegistryRecordLookup
> {}

/**
 * Props for {@link RegistryRecord.lookup}: find a record this stack doesn't
 * manage, in the ambient account and region.
 */
export interface RegistryRecordLookup {
  /** The id of the registry the existing record belongs to. */
  registryId: string;
  /** The id of the existing record. */
  recordId: string;
}

/**
 * A record of an Amazon Bedrock AgentCore agent registry: one MCP server,
 * agent or set of skills, listed where an organization's agents look for
 * what they may use.
 *
 * ### Listing an MCP server
 * **Example:** A server and its tools, submitted for approval
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const tickets = yield* AWS.BedrockAgentCore.RegistryRecord("Tickets", {
 *   registryId: catalog.registryId,
 *   description: "Search and update support tickets.",
 *   descriptorType: "MCP",
 *   descriptors: {
 *     mcp: {
 *       server: {
 *         schemaVersion: "2025-12-11",
 *         inlineContent: JSON.stringify({
 *           name: "com.example/tickets",
 *           description: "Search and update support tickets.",
 *           version: "1.0.0",
 *         }),
 *       },
 *     },
 *   },
 *   recordVersion: "1.0.0",
 *   submit: true,
 * });
 * ```
 *
 * ### Listing anything else
 * **Example:** A custom record
 * ```typescript
 * const runbook = yield* AWS.BedrockAgentCore.RegistryRecord("Runbook", {
 *   registryId: catalog.registryId,
 *   descriptorType: "CUSTOM",
 *   descriptors: { custom: { inlineContent: JSON.stringify({ url: "https://example.com/runbook" }) } },
 * });
 * ```
 *
 * @resource
 */
export const RegistryRecord = Resource<RegistryRecord>("AWS.BedrockAgentCore.RegistryRecord");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

const idOf = (arn: string) => arn.slice(arn.lastIndexOf("/") + 1);

export const RegistryRecordProvider = () =>
  Provider.effect(
    RegistryRecord,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<RegistryRecordProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (registryId: string, recordId: string) {
        return yield* control
          .getRegistryRecord({ registryId, recordId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (registryId: string, name: string) {
        const pages = yield* control.listRegistryRecords.pages({ registryId, name }).pipe(
          Stream.runCollect,
          // A registry that is gone has no records.
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
        );
        const summary = Array.from(pages)
          .flatMap((page) => page.registryRecords ?? [])
          .find((each) => each.name === name);
        return summary === undefined
          ? undefined
          : yield* getOrUndefined(registryId, summary.recordId);
      });

      const waitForSettled = Effect.fn(function* (registryId: string, recordId: string) {
        return yield* getOrUndefined(registryId, recordId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (record) => record === undefined || !TRANSIENT.has(record.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (registryId: string, record: control.GetRegistryRecordResponse) => ({
        recordId: record.recordId,
        recordArn: record.recordArn,
        registryId,
        name: record.name,
        status: record.status as string,
      });

      return {
        stables: ["recordId", "recordArn", "registryId", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.registryId !== (output?.registryId ?? olds.registryId) ||
            news.descriptorType !== olds.descriptorType ||
            JSON.stringify(news.descriptors) !== JSON.stringify(olds.descriptors)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ registryId, recordId }) {
          const record = yield* getOrUndefined(registryId, recordId);
          return record === undefined ? undefined : toAttributes(registryId, record);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const registryId = output?.registryId ?? olds?.registryId;
          if (registryId === undefined) return undefined;
          const record = output?.recordId
            ? yield* getOrUndefined(registryId, output.recordId)
            : yield* findByName(registryId, yield* createName(id, olds ?? {}));
          return record === undefined ? undefined : toAttributes(registryId, record);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const registryId = props.registryId;

          // 1. OBSERVE
          let record = output?.recordId
            ? yield* getOrUndefined(registryId, output.recordId)
            : undefined;
          if (record === undefined) record = yield* findByName(registryId, name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (record === undefined) {
            const created = yield* control
              .createRegistryRecord({
                registryId,
                name,
                description: redact(props.description),
                descriptorType: props.descriptorType,
                descriptors: props.descriptors,
                recordVersion: props.recordVersion,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            record =
              created === undefined
                ? yield* findByName(registryId, name)
                : yield* getOrUndefined(registryId, idOf(created.recordArn));
          }
          if (record === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `registry record '${name}' was neither created nor found`,
            });
          }
          record = (yield* waitForSettled(registryId, record.recordId)) ?? record;
          if (record.status === "CREATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `registry record '${name}' failed: ${record.statusReason ?? "unknown"}`,
            });
          }

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (unredact(record.description) ?? undefined) !== props.description ||
            (props.recordVersion !== undefined && record.recordVersion !== props.recordVersion);
          if (drifted) {
            yield* control
              .updateRegistryRecord({
                registryId,
                recordId: record.recordId,
                description: { optionalValue: redact(props.description) },
                recordVersion: props.recordVersion,
              })
              .pipe(retryWhileConflict);
            record = (yield* waitForSettled(registryId, record.recordId)) ?? record;
          }
          // A draft is submitted once: an approved or pending record stays as it is.
          if (props.submit === true && record.status === "DRAFT") {
            yield* control
              .submitRegistryRecordForApproval({ registryId, recordId: record.recordId })
              .pipe(retryWhileConflict);
            record = (yield* waitForSettled(registryId, record.recordId)) ?? record;
          }

          // 4. RETURN fresh attributes.
          yield* session.note(record.recordId);
          return toAttributes(registryId, record);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteRegistryRecord({ registryId: output.registryId, recordId: output.recordId })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The registry cannot be deleted while a record of it remains.
          yield* getOrUndefined(output.registryId, output.recordId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (record) => record === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
