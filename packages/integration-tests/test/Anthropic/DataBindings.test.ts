import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import {
  DataAgent,
  DataDeployment,
  DataFleet,
  DataMemory,
  DataSkill,
  DataVault,
} from "./fixtures/data-resources.ts";
import AnthropicDataWorker from "./fixtures/data-worker.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AnthropicDataBindingsStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const agent = yield* DataAgent;
    yield* DataFleet;
    const memory = yield* DataMemory;
    const vault = yield* DataVault;
    const skill = yield* DataSkill;
    const deployment = yield* DataDeployment;
    const worker = yield* AnthropicDataWorker;
    return {
      url: worker.url.as<string>(),
      agentId: agent.agentId,
      vaultId: vault.vaultId,
      memoryStoreId: memory.memoryStoreId,
      skillId: skill.skillId,
      skillVersion: skill.latestVersion,
      deploymentId: deployment.deploymentId,
    };
  }),
);

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:anthropic", "provider:cloudflare", "provider:cloudflare:worker", "live"];

const get = <A>(path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    // A fresh workers.dev URL answers 404 until it propagates.
    const client = HttpClient.filterStatus(
      yield* HttpClient.HttpClient,
      (status) => status !== 404,
    );
    const res = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    const body = (yield* res.json) as A & { error?: string; detail?: string };
    expect(body.detail).toBeUndefined();
    expect(res.status).toBe(200);
    return body;
  });

describe("CountMessageTokens", () => {
  test(
    "counts a prompt's input tokens",
    Effect.gen(function* () {
      const body = yield* get<{ input_tokens: number }>("/tokens");
      expect(body.input_tokens).toBeGreaterThan(5);
      expect(body.input_tokens).toBeLessThan(100);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("CreateDream", () => {
  // Dreams are a research preview. An enrolled organization runs the whole
  // lifecycle; any other is refused with the typed `NotFound`.
  test(
    "starts, reads, cancels and archives a dream, or is refused outside the preview",
    Effect.gen(function* () {
      const { memoryStoreId } = yield* stack;
      const body = yield* get<{
        enrolled: boolean;
        id?: string;
        listed?: boolean;
        archivedAt?: string | null;
      }>(`/dream?store=${memoryStoreId}`);
      expect(body.enrolled).toBe(!!process.env.ANTHROPIC_TEST_DREAMS);
      if (body.enrolled) {
        expect(body.id).toMatch(/^drm_/);
        expect(body.listed).toBe(true);
        expect(body.archivedAt).not.toBeNull();
      }
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadModels", () => {
  test(
    "resolves an alias, reports a missing model, and lists active models",
    Effect.gen(function* () {
      const body = yield* get<{
        id: string;
        maxInputTokens: number;
        missing: boolean;
        listed: string[];
      }>("/models");
      expect(body.id).toMatch(/^claude-haiku-4-5/);
      expect(body.maxInputTokens).toBeGreaterThanOrEqual(200_000);
      expect(body.missing).toBe(true);
      expect(body.listed).toContain(body.id);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadFiles, WriteFiles, ReadWriteFiles", () => {
  test(
    "uploads, reads, lists and deletes a file",
    Effect.gen(function* () {
      const body = yield* get<{
        id: string;
        filename: string;
        mimeType: string;
        sizeBytes: number;
        expiresAt: string | null;
        listed: boolean;
        download: string;
        gone: boolean;
      }>("/files");
      expect(body.id).toMatch(/^file_/);
      expect(body.filename).toBe("data-bindings.csv");
      expect(body.mimeType).toBe("text/csv");
      expect(body.sizeBytes).toBe(14);
      expect(body.expiresAt).not.toBeNull();
      expect(body.listed).toBe(true);
      expect(body.download).toMatch(/^refused:/);
      expect(body.gone).toBe(true);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("CreateMessageBatch", () => {
  test(
    "starts a batch, lists it, and cancels another",
    Effect.gen(function* () {
      const created = yield* get<{ id: string; status: string; listed: boolean }>("/batch/create");
      expect(created.id).toMatch(/^msgbatch_/);
      expect(created.status).toBe("in_progress");
      expect(created.listed).toBe(true);

      const cancelled = yield* get<{ id: string; cancelInitiatedAt: string | null }>(
        "/batch/cancel",
      );
      expect(cancelled.cancelInitiatedAt).not.toBeNull();

      // Both end within minutes: one cancelled, one with its single answer.
      for (const id of [cancelled.id, created.id]) {
        const ended = yield* get<{
          status: string;
          results?: { customId: string; type: string; text: string[] }[];
        }>(`/batch/results?id=${id}`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (body) => body.status === "ended",
            times: 40,
          }),
        );
        expect(ended.status).toBe("ended");
        if (id === created.id) {
          expect(ended.results).toHaveLength(1);
          expect(ended.results?.[0].customId).toBe("ping");
          expect(ended.results?.[0].type).toBe("succeeded");
          expect(ended.results?.[0].text.join("").toLowerCase()).toContain("pong");
        }
        const deleted = yield* get<{ status: string; gone: boolean }>(`/batch/delete?id=${id}`);
        expect(deleted.gone).toBe(true);
      }
    }),
    { tags, timeout: 300_000 },
  );
});

describe("CreateUserProfile", () => {
  test(
    "creates, updates, reads, lists and deletes a profile",
    Effect.gen(function* () {
      const body = yield* get<{
        id: string;
        accessType: string;
        enforcementStatus: string;
        name: string;
        referenceId: string;
        entityType: string;
        metadata: Record<string, string>;
        listed: boolean;
        actionUrl: string;
        gone: boolean;
      }>("/profiles?ref=data-bindings");
      expect(body.id).toMatch(/^uprof_/);
      expect(body.accessType).toBe("application");
      expect(body.enforcementStatus).toBe("unrestricted");
      expect(body.name).toBe("Data bindings renamed");
      expect(body.referenceId).toBe("data-bindings");
      expect(body.entityType).toBe("business");
      expect(body.metadata.purpose).toBe("bindings-test");
      expect(body.listed).toBe(true);
      // This organization is in no program that asks end users to verify.
      expect(body.actionUrl).toBe("NotFound:not found");
      expect(body.gone).toBe(true);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadEligibilityLists", () => {
  test(
    "asks for a policy's lists",
    Effect.gen(function* () {
      const body = yield* get<Record<string, string>>("/eligibility");
      // Anthropic has approved this organization for no policy's lists.
      expect(body).toEqual({ list: "NotFound", get: "missing", download: "NotFound" });
    }),
    { tags, timeout: 120_000 },
  );
});

describe("CreateVault", () => {
  test(
    "creates a vault tagged with its host, adds a credential, lists, archives and deletes it",
    Effect.gen(function* () {
      const body = yield* get<{
        id: string;
        metadata: Record<string, string>;
        name: string;
        credentialId: string;
        listed: string[];
        archivedAt: string | null;
        gone: boolean;
      }>("/vaults");
      expect(body.id).toMatch(/^vlt_/);
      expect(body.metadata.external_user_id).toBe("usr_data_bindings");
      expect(body.metadata["alchemy::id"]).toBe("AnthropicDataWorker");
      expect(body.name).toBe("Renamed user");
      expect(body.credentialId).toMatch(/^vcrd_/);
      // Only the vaults this host created: not the stack's own DataVault.
      expect(body.listed).toEqual([body.id]);
      expect(body.archivedAt).not.toBeNull();
      expect(body.gone).toBe(true);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("WriteVault", () => {
  test(
    "adds, rotates, reads, lists, archives and deletes a credential in the bound vault",
    Effect.gen(function* () {
      const { vaultId } = yield* stack;
      const body = yield* get<{
        id: string;
        vaultId: string;
        name: string;
        metadata: Record<string, string>;
        listed: string[];
        validation: string;
        archivedAt: string | null;
        gone: boolean;
      }>("/credentials");
      expect(body.id).toMatch(/^vcrd_/);
      expect(body.vaultId).toBe(vaultId);
      expect(body.name).toBe("Example rotated");
      expect(body.metadata.purpose).toBe("bindings-test");
      expect(body.listed).toEqual([body.id]);
      expect(body.validation).toBe("CredentialNotValidatable");
      expect(body.archivedAt).not.toBeNull();
      expect(body.gone).toBe(true);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadAgent", () => {
  test(
    "reads the bound agent and its versions",
    Effect.gen(function* () {
      const { agentId } = yield* stack;
      const body = yield* get<{
        id: string;
        version: number;
        firstVersion: number;
        versions: number[];
      }>("/agent");
      expect(body.id).toBe(agentId);
      expect(body.firstVersion).toBe(1);
      expect(body.versions).toContain(body.version);
      expect(body.versions).toContain(1);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadSkill", () => {
  test(
    "reads the bound skill, its versions, and downloads a version",
    Effect.gen(function* () {
      const { skillId, skillVersion } = yield* stack;
      const body = yield* get<{
        id: string;
        latest: string;
        versions: string[];
        name: string;
        missing: boolean;
        downloaded: number;
      }>("/skill");
      expect(body.id).toBe(skillId);
      expect(body.latest).toBe(skillVersion);
      expect(body.versions).toContain(skillVersion);
      expect(body.name).toBe("data-bindings");
      expect(body.missing).toBe(true);
      expect(body.downloaded).toBeGreaterThan(50);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadMemoryStore, WriteMemoryStore", () => {
  test(
    "reads a document's history and redacts a past version",
    Effect.gen(function* () {
      const body = yield* get<{
        operations: string[];
        originalContent: string;
        redactedAt: string | null;
        redactedContent: string | null;
        missing: boolean;
      }>("/memory-versions?run=versions");
      expect(body.operations).toEqual(["created", "modified"]);
      expect(body.originalContent).toBe("the secret");
      expect(body.redactedAt).not.toBeNull();
      expect(body.redactedContent).toBeNull();
      expect(body.missing).toBe(true);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("RunDeployment", () => {
  test(
    "runs the bound deployment now and reads the run",
    Effect.gen(function* () {
      const { deploymentId } = yield* stack;
      const run = yield* get<{ id: string; deploymentId: string; sessionId: string | null }>(
        "/deployment/run",
      );
      expect(run.deploymentId).toBe(deploymentId);

      const runs = yield* get<{
        sessionId: string | null;
        error: unknown;
        listed: string[];
        failed: number;
        missing: boolean;
      }>(`/deployment/runs?id=${run.id}`);
      expect(runs.error).toBeNull();
      expect(runs.sessionId).toMatch(/^sesn_/);
      expect(runs.listed).toContain(run.id);
      expect(runs.failed).toBe(0);
      expect(runs.missing).toBe(true);
    }),
    { tags, timeout: 180_000 },
  );
});

describe("PollWork", () => {
  test(
    "reads a self-hosted queue's depth, and refuses worker calls without an environment key",
    Effect.gen(function* () {
      const body = yield* get<{
        depthBefore: number;
        depthQueued: number;
        workersPolling: number | null;
        poll: string;
        list: string;
        missing: boolean;
      }>("/work");
      expect(body.depthQueued).toBe(body.depthBefore + 1);
      expect(body.poll).toBe("EnvironmentKeyRequired");
      expect(body.list).toBe("EnvironmentKeyRequired");
      expect(body.missing).toBe(true);
    }),
    { tags, timeout: 180_000 },
  );

  // An environment key is generated in the Console only, for an environment
  // that already exists: deploy with NO_DESTROY=1, generate a key for
  // DataFleet, and rerun with ANTHROPIC_TEST_ENVIRONMENT_KEY set.
  test.skipIf(!process.env.ANTHROPIC_TEST_ENVIRONMENT_KEY)(
    "takes a session's work, acknowledges, heartbeats, tags and stops it",
    Effect.gen(function* () {
      const body = yield* get<{
        polled: boolean;
        dataType: string;
        acknowledgedAt: string | null;
        leaseExtended: boolean;
        metadata: Record<string, string>;
        listed: boolean;
      }>("/work/run");
      expect(body.polled).toBe(true);
      expect(body.dataType).toBe("session");
      expect(body.acknowledgedAt).not.toBeNull();
      expect(body.leaseExtended).toBe(true);
      expect(body.metadata.worker).toBe("data-bindings");
      expect(body.listed).toBe(true);
    }),
    { tags, timeout: 180_000 },
  );
});

describe("CreateSession", () => {
  test(
    "updates a session, mounts and unmounts a file, and reads its threads",
    Effect.gen(function* () {
      const body = yield* get<{
        title: string;
        metadata: Record<string, string>;
        resourceType: string;
        readType: string;
        resources: number;
        after: number;
        threads: number;
        threadEvents: number;
        missingThread: boolean;
      }>("/session-extras");
      expect(body.title).toBe("data-bindings renamed");
      expect(body.metadata.purpose).toBe("extras");
      expect(body.metadata["alchemy::id"]).toBe("AnthropicDataWorker");
      expect(body.resourceType).toBe("file");
      expect(body.readType).toBe("file");
      expect(body.resources).toBe(1);
      expect(body.after).toBe(0);
      expect(body.missingThread).toBe(true);
    }),
    { tags, timeout: 180_000 },
  );
});
