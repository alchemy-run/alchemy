import * as Glue from "@alchemy.run/aws/Glue";
import { Role } from "@alchemy.run/aws/IAM";
import * as Lambda from "@alchemy.run/aws/Lambda";
import { Bucket } from "@alchemy.run/aws/S3";
import * as Output from "alchemy/Output";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

/**
 * The lineage graph has no delete API, so every run posts the same job and
 * datasets and the suite owns one standing set of nodes.
 */
export const LINEAGE_NAMESPACE = "alchemy-glue-bindings";
export const LINEAGE_JOB = "lineage-fixture";
export const LINEAGE_INPUT = "fixture_input";
export const LINEAGE_OUTPUT = "fixture_output";
/** A fixed OpenLineage run id (a UUID), reused by every run. */
const LINEAGE_RUN_ID = "0193a8f0-5c1e-7000-8000-a1c4e3b00001";

export class GlueTestFunction extends Lambda.Function<Lambda.Function>()("GlueTestFunction") {}

export default GlueTestFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(90),
  },
  Effect.gen(function* () {
    const bucket = yield* Bucket("GlueBindingsBucket", { forceDestroy: true });

    const role = yield* Role("GlueBindingsRole", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "glue.amazonaws.com" },
            Action: ["sts:AssumeRole"],
          },
        ],
      },
      managedPolicyArns: [
        "arn:aws:iam::aws:policy/service-role/AWSGlueServiceRole",
        "arn:aws:iam::aws:policy/AmazonS3FullAccess",
      ],
    });

    const database = yield* Glue.Database("BindingsDatabase", {});

    const table = yield* Glue.Table("BindingsEvents", {
      databaseName: database.databaseName,
      storageDescriptor: {
        location: Output.interpolate`s3://${bucket.bucketName}/events/`,
        columns: [
          { name: "id", type: "string" },
          { name: "amount", type: "double" },
        ],
      },
      partitionKeys: [{ name: "dt", type: "string" }],
      parameters: { classification: "json" },
    });

    const job = yield* Glue.Job("BindingsJob", {
      role: role.roleArn,
      command: {
        name: "pythonshell",
        pythonVersion: "3.9",
        scriptLocation: Output.interpolate`s3://${bucket.bucketName}/scripts/noop.py`,
      },
      maxCapacity: 0.0625,
      glueVersion: "3.0",
      timeout: "10 minutes",
    });

    const crawler = yield* Glue.Crawler("BindingsCrawler", {
      role: role.roleArn,
      databaseName: database.databaseName,
      targets: {
        s3Targets: [{ path: Output.interpolate`s3://${bucket.bucketName}/crawl/` }],
      },
    });

    // GLUE_SESSIONS belongs to this fixture; SystemTable.test.ts owns
    // GLUE_JOB_RUNS, so the two suites never toggle the same setting.
    const sessions = yield* Glue.SystemTable("BindingsSessions", { type: "GLUE_SESSIONS" });
    // A catalog asset for SearchAssets to find.
    yield* Glue.Asset("BindingsGuide", {
      type: "amazon::ReferenceLink",
      name: "Alchemy bindings guide",
      description: "How the Glue bindings fixture reads its events table.",
      forms: {
        "amazon::ReferenceLink": {
          uri: Output.interpolate`s3://${bucket.bucketName}/guides/bindings.md`,
        },
      },
    });

    // Event sources: the deploys prove the EventBridge rule + invoke
    // permission wiring for both Glue detail types.
    yield* Glue.consumeJobEvents({ states: ["FAILED", "TIMEOUT"] }, (events) =>
      Stream.runForEach(events, (event) => Effect.log(`glue job event: ${event.detail.jobName}`)),
    );
    yield* Glue.consumeCrawlerEvents({ states: ["Succeeded"] }, (events) =>
      Stream.runForEach(events, (event) =>
        Effect.log(`glue crawler event: ${event.detail.crawlerName}`),
      ),
    );

    // Job-scoped bindings.
    const startJobRun = yield* Glue.StartJobRun(job);
    const getJobRun = yield* Glue.GetJobRun(job);
    const getJobRuns = yield* Glue.GetJobRuns(job);
    const batchStopJobRun = yield* Glue.BatchStopJobRun(job);
    const getJobBookmark = yield* Glue.GetJobBookmark(job);
    const resetJobBookmark = yield* Glue.ResetJobBookmark(job);

    // Crawler-scoped bindings.
    const startCrawler = yield* Glue.StartCrawler(crawler);
    const stopCrawler = yield* Glue.StopCrawler(crawler);
    const getCrawler = yield* Glue.GetCrawler(crawler);

    // Catalog bindings.
    const getTables = yield* Glue.GetTables(database);
    const getTable = yield* Glue.GetTable(table);
    const getPartitions = yield* Glue.GetPartitions(table);
    const getPartition = yield* Glue.GetPartition(table);
    const createPartition = yield* Glue.CreatePartition(table);
    const batchCreatePartition = yield* Glue.BatchCreatePartition(table);
    const batchGetPartition = yield* Glue.BatchGetPartition(table);
    const updatePartition = yield* Glue.UpdatePartition(table);
    const batchUpdatePartition = yield* Glue.BatchUpdatePartition(table);
    const deletePartition = yield* Glue.DeletePartition(table);
    const batchDeletePartition = yield* Glue.BatchDeletePartition(table);

    // Account-level lineage bindings and the system table read.
    const postLineageEvent = yield* Glue.PostLineageEvent();
    const getLineageNode = yield* Glue.GetLineageNode();
    const getSystemTable = yield* Glue.GetSystemTable(sessions);
    const updateSystemTable = yield* Glue.UpdateSystemTable(sessions);
    const getCatalogDiscovery = yield* Glue.GetCatalogDiscovery();
    const putCatalogDiscovery = yield* Glue.PutCatalogDiscovery();
    // Glossary bindings. One term is declared; the others are made at runtime.
    const glossary = yield* Glue.Glossary("BindingsGlossary", {
      description: "What the bindings fixture's words mean.",
    });
    const declared = yield* Glue.GlossaryTerm("Declared", { glossary: glossary.glossaryId });
    const declaredTermId = yield* declared.termId;
    const getGlossary = yield* Glue.GetGlossary(glossary);
    const updateGlossary = yield* Glue.UpdateGlossary(glossary);
    const createGlossaryTerm = yield* Glue.CreateGlossaryTerm(glossary);
    const listGlossaryTerms = yield* Glue.ListGlossaryTerms(glossary);
    const getGlossaryTerm = yield* Glue.GetGlossaryTerm(glossary);
    const updateGlossaryTerm = yield* Glue.UpdateGlossaryTerm(glossary);
    const deleteGlossaryTerm = yield* Glue.DeleteGlossaryTerm(glossary);

    // Catalog-wide bindings.
    const searchAssets = yield* Glue.SearchAssets();

    const bound = {
      getGlossary,
      updateGlossary,
      createGlossaryTerm,
      listGlossaryTerms,
      getGlossaryTerm,
      updateGlossaryTerm,
      deleteGlossaryTerm,
      startJobRun,
      getJobRun,
      getJobRuns,
      batchStopJobRun,
      getJobBookmark,
      resetJobBookmark,
      startCrawler,
      stopCrawler,
      getCrawler,
      getTables,
      getTable,
      getPartitions,
      getPartition,
      createPartition,
      batchCreatePartition,
      batchGetPartition,
      updatePartition,
      batchUpdatePartition,
      deletePartition,
      batchDeletePartition,
      postLineageEvent,
      getLineageNode,
      getSystemTable,
      updateSystemTable,
      getCatalogDiscovery,
      putCatalogDiscovery,
      searchAssets,
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;

        if (request.method === "GET" && pathname === "/bindings") {
          return yield* HttpServerResponse.json({ bound: Object.keys(bound) });
        }

        // List the job's runs (empty on a fresh job) — proves GetJobRuns.
        if (request.method === "GET" && pathname === "/job-runs") {
          const { JobRuns } = yield* getJobRuns({ MaxResults: 10 });
          return yield* HttpServerResponse.json({
            count: (JobRuns ?? []).length,
          });
        }

        // Bookmarks: a job that has never run with bookmarks enabled has no
        // entry — both operations surface the typed EntityNotFoundException.
        if (request.method === "GET" && pathname === "/job-bookmark") {
          const bookmark = yield* getJobBookmark().pipe(
            Effect.map((r) => r.JobBookmarkEntry ?? "none"),
            Effect.catchTag("EntityNotFoundException", () => Effect.succeed("none" as const)),
          );
          const reset = yield* resetJobBookmark().pipe(
            Effect.map(() => "reset" as const),
            Effect.catchTag("EntityNotFoundException", () => Effect.succeed("none" as const)),
          );
          return yield* HttpServerResponse.json({ bookmark, reset });
        }

        // Start a real (cheap pythonshell) run, read it back, then stop it —
        // proves StartJobRun + GetJobRun + BatchStopJobRun end to end.
        if (request.method === "POST" && pathname === "/job-run") {
          const { JobRunId } = yield* startJobRun({}).pipe(
            Effect.retry({
              while: (e): boolean => e._tag === "GlueRoleNotAssumable",
              schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(6)]),
            }),
          );
          const { JobRun } = yield* getJobRun({ RunId: JobRunId! });
          const stopped = yield* batchStopJobRun({ JobRunIds: [JobRunId!] });
          return yield* HttpServerResponse.json({
            runId: JobRunId,
            state: JobRun?.JobRunState,
            stopSubmitted: (stopped.SuccessfulSubmissions ?? []).length,
            stopErrors: (stopped.Errors ?? []).length,
          });
        }

        // SearchAssets finds the fixture's own asset by its name.
        if (request.method === "GET" && pathname === "/search-assets") {
          const { Items } = yield* searchAssets({ SearchText: "Alchemy bindings guide" });
          const found = (Items ?? []).find((item) => item.Name === "Alchemy bindings guide");
          return yield* HttpServerResponse.json({
            found: found !== undefined,
            name: found?.Name,
            type: found?.AssetTypeId,
          });
        }

        // GetCrawler reads the crawler's live state — proves the op + grant.
        if (request.method === "GET" && pathname === "/crawler") {
          const { Crawler } = yield* getCrawler();
          return yield* HttpServerResponse.json({
            name: Crawler?.Name,
            state: Crawler?.State,
          });
        }

        // StopCrawler on an idle crawler surfaces the typed
        // CrawlerNotRunningException — proves the op + IAM grant cheaply.
        if (request.method === "POST" && pathname === "/crawler-stop") {
          const result = yield* stopCrawler().pipe(
            Effect.map(() => "stopped" as const),
            Effect.catchTag("CrawlerNotRunningException", () =>
              Effect.succeed("not-running" as const),
            ),
            Effect.catchTag("CrawlerStoppingException", () => Effect.succeed("stopping" as const)),
          );
          return yield* HttpServerResponse.json({ result });
        }

        // Start a crawl (empty S3 prefix) and immediately cancel it —
        // proves StartCrawler + StopCrawler live.
        if (request.method === "POST" && pathname === "/crawler-run") {
          const started = yield* startCrawler().pipe(
            Effect.map(() => "started" as const),
            Effect.catchTag("CrawlerRunningException", () =>
              Effect.succeed("already-running" as const),
            ),
          );
          const stopped = yield* stopCrawler().pipe(
            Effect.map(() => "stopped" as const),
            Effect.catchTag("CrawlerNotRunningException", () =>
              Effect.succeed("not-running" as const),
            ),
            Effect.catchTag("CrawlerStoppingException", () => Effect.succeed("stopping" as const)),
          );
          return yield* HttpServerResponse.json({ started, stopped });
        }

        // Catalog reads — proves GetTable + GetTables.
        if (request.method === "GET" && pathname === "/table") {
          const { Table } = yield* getTable();
          const { TableList } = yield* getTables();
          return yield* HttpServerResponse.json({
            name: Table?.Name,
            columns: (Table?.StorageDescriptor?.Columns ?? []).map((c) => c.Name),
            partitionKeys: (Table?.PartitionKeys ?? []).map((k) => k.Name),
            tables: (TableList ?? []).map((t) => t.Name),
          });
        }

        // Full partition lifecycle — proves CreatePartition, GetPartition,
        // UpdatePartition, BatchCreatePartition, GetPartitions,
        // DeletePartition.
        if (request.method === "POST" && pathname === "/partitions") {
          yield* createPartition({
            PartitionInput: { Values: ["2026-01-01"] },
          }).pipe(Effect.catchTag("AlreadyExistsException", () => Effect.succeed({})));
          const created = yield* getPartition({
            PartitionValues: ["2026-01-01"],
          });
          yield* updatePartition({
            PartitionValueList: ["2026-01-01"],
            PartitionInput: {
              Values: ["2026-01-01"],
              Parameters: { updated: "true" },
            },
          });
          const updated = yield* getPartition({
            PartitionValues: ["2026-01-01"],
          });
          const batch = yield* batchCreatePartition({
            PartitionInputList: [{ Values: ["2026-01-02"] }, { Values: ["2026-01-03"] }],
          });
          // Bulk update the batch-created partitions' parameters.
          const batchUpdated = yield* batchUpdatePartition({
            Entries: ["2026-01-02", "2026-01-03"].map((dt) => ({
              PartitionValueList: [dt],
              PartitionInput: {
                Values: [dt],
                Parameters: { bulkUpdated: "true" },
              },
            })),
          });
          // Bulk read all three back (one miss to prove UnprocessedKeys).
          const bulk = yield* batchGetPartition({
            PartitionsToGet: [
              { Values: ["2026-01-01"] },
              { Values: ["2026-01-02"] },
              { Values: ["2026-01-03"] },
            ],
          });
          const all = yield* getPartitions();
          // Bulk delete two, single-delete the third.
          const batchDeleted = yield* batchDeletePartition({
            PartitionsToDelete: [{ Values: ["2026-01-02"] }, { Values: ["2026-01-03"] }],
          });
          yield* deletePartition({ PartitionValues: ["2026-01-01"] }).pipe(
            Effect.catchTag("EntityNotFoundException", () => Effect.void),
          );
          const after = yield* getPartitions();
          return yield* HttpServerResponse.json({
            created: created.Partition?.Values,
            updatedParam: updated.Partition?.Parameters?.updated,
            batchErrors: (batch.Errors ?? []).length,
            batchUpdateErrors: (batchUpdated.Errors ?? []).length,
            bulkRead: (bulk.Partitions ?? []).length,
            bulkUpdatedParams: (bulk.Partitions ?? []).filter(
              (p) => p.Parameters?.bulkUpdated === "true",
            ).length,
            count: (all.Partitions ?? []).length,
            batchDeleteErrors: (batchDeleted.Errors ?? []).length,
            remaining: (after.Partitions ?? []).length,
          });
        }

        // Post a START and a COMPLETE run event, then a malformed one for the
        // typed InvalidInputException: proves PostLineageEvent.
        if (request.method === "POST" && pathname === "/lineage") {
          const eventTime = yield* Effect.sync(() => new Date().toISOString());
          const event = (eventType: string) =>
            JSON.stringify({
              eventType,
              eventTime,
              run: { runId: LINEAGE_RUN_ID },
              job: { namespace: LINEAGE_NAMESPACE, name: LINEAGE_JOB },
              inputs: [{ namespace: LINEAGE_NAMESPACE, name: LINEAGE_INPUT }],
              outputs: [{ namespace: LINEAGE_NAMESPACE, name: LINEAGE_OUTPUT }],
              producer: "https://alchemy.run",
              schemaURL: "https://openlineage.io/spec/2-0-2/OpenLineage.json#/$defs/RunEvent",
            });
          yield* postLineageEvent({ Event: Redacted.make(event("START")) });
          yield* postLineageEvent({ Event: Redacted.make(event("COMPLETE")) });
          const malformed = yield* postLineageEvent({ Event: Redacted.make("{}") }).pipe(
            Effect.map(() => "accepted" as const),
            Effect.catchTag("InvalidInputException", (e) => Effect.succeed(e._tag)),
          );
          return yield* HttpServerResponse.json({ eventTime, malformed });
        }

        // Read one lineage node by source identifier. Glue builds the graph
        // in the background, so a node that isn't there yet is the typed
        // EntityNotFoundException: proves GetLineageNode.
        if (request.method === "GET" && pathname === "/lineage-node") {
          const node = yield* getLineageNode({
            Identifier: url.searchParams.get("identifier") ?? "",
          }).pipe(
            Effect.map((r) => ({
              tag: "Ok" as const,
              id: r.Id,
              typeName: r.TypeName,
              sourceIdentifier: r.SourceIdentifier,
              eventTimestamp: r.EventTimestamp?.toISOString(),
              upstream: (r.UpstreamNodes ?? []).map((n) => n.Id),
              downstream: (r.DownstreamNodes ?? []).map((n) => n.Id),
            })),
            Effect.catchTag("EntityNotFoundException", (e) => Effect.succeed({ tag: e._tag })),
          );
          return yield* HttpServerResponse.json(node);
        }

        // GetSystemTable reads the bound system table's status (injected
        // type): proves the op and its grant.
        if (request.method === "GET" && pathname === "/system-table") {
          const table = yield* getSystemTable();
          return yield* HttpServerResponse.json({
            type: table.SystemTableType,
            status: table.Status,
            tableArn: table.TableArn,
          });
        }

        // UpdateSystemTable turns the bound table on again (it already is,
        // so nothing changes) and sends an unknown action for the typed
        // InvalidInputException: proves the op, its grant and the injected
        // type.
        if (request.method === "POST" && pathname === "/system-table") {
          yield* updateSystemTable({ Action: "ENABLE" });
          const unknown = yield* updateSystemTable({ Action: "PAUSE" }).pipe(
            Effect.map(() => "accepted" as const),
            Effect.catchTag("InvalidInputException", (e) => Effect.succeed(e._tag)),
          );
          return yield* HttpServerResponse.json({ unknown });
        }

        // GetCatalogDiscovery reads the account's mode, and
        // PutCatalogDiscovery puts the same mode back, which Glue treats as
        // no change: proves both ops and their grants without flipping the
        // account setting.
        if (request.method === "POST" && pathname === "/catalog-discovery") {
          const before = yield* getCatalogDiscovery();
          const put = yield* putCatalogDiscovery({ Mode: before.Mode ?? "OPTED_OUT" });
          return yield* HttpServerResponse.json({
            before: before.Mode ?? "OPTED_OUT",
            after: put.Mode,
            errors: (put.Errors ?? []).length,
          });
        }

        if (request.method === "GET" && pathname === "/glossary") {
          const glossary = yield* getGlossary();
          const declared = yield* getGlossaryTerm({ Identifier: yield* declaredTermId });
          return yield* HttpServerResponse.json({
            description: glossary.Description,
            declared: declared.Name,
          });
        }

        if (request.method === "POST" && pathname === "/glossary") {
          yield* updateGlossary({ Description: "changed at runtime" });
          return yield* HttpServerResponse.json({
            description: (yield* getGlossary()).Description,
          });
        }

        if (request.method === "POST" && pathname === "/glossary-terms") {
          // A term made, read, changed, listed and deleted at runtime. A
          // leftover from an interrupted run is deleted first.
          const names = (terms: { Items?: ReadonlyArray<{ Id?: string; Name?: string }> }) =>
            terms.Items ?? [];
          for (const term of names(yield* listGlossaryTerms())) {
            if (term.Name === "Runtime") yield* deleteGlossaryTerm({ Identifier: term.Id! });
          }
          const created = yield* createGlossaryTerm({
            Name: "Runtime",
            ShortDescription: "made by the function",
          });
          const duplicate = yield* createGlossaryTerm({ Name: "Runtime" }).pipe(
            Effect.as("created"),
            Effect.catchTag("AlreadyExistsException", (e) => Effect.succeed(e._tag)),
          );
          yield* updateGlossaryTerm({ Identifier: created.Id!, ShortDescription: "changed" });
          const read = yield* getGlossaryTerm({ Identifier: created.Id! });
          const listed = names(yield* listGlossaryTerms()).map((term) => term.Name);
          yield* deleteGlossaryTerm({ Identifier: created.Id! });
          const gone = yield* getGlossaryTerm({ Identifier: created.Id! }).pipe(
            Effect.as("found"),
            Effect.catchTag("EntityNotFoundException", (e) => Effect.succeed(e._tag)),
          );
          return yield* HttpServerResponse.json({
            created: created.Name,
            duplicate,
            shortDescription: read.ShortDescription,
            listed: listed.toSorted(),
            gone,
            remaining: names(yield* listGlossaryTerms()).map((term) => term.Name),
          });
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Lambda.EventSource,
        Glue.GetGlossaryHttp,
        Glue.UpdateGlossaryHttp,
        Glue.CreateGlossaryTermHttp,
        Glue.ListGlossaryTermsHttp,
        Glue.GetGlossaryTermHttp,
        Glue.UpdateGlossaryTermHttp,
        Glue.DeleteGlossaryTermHttp,
        Glue.StartJobRunHttp,
        Glue.GetJobRunHttp,
        Glue.GetJobRunsHttp,
        Glue.BatchStopJobRunHttp,
        Glue.GetJobBookmarkHttp,
        Glue.ResetJobBookmarkHttp,
        Glue.StartCrawlerHttp,
        Glue.StopCrawlerHttp,
        Glue.GetCrawlerHttp,
        Glue.GetTablesHttp,
        Glue.GetTableHttp,
        Glue.GetPartitionsHttp,
        Glue.GetPartitionHttp,
        Glue.CreatePartitionHttp,
        Glue.BatchCreatePartitionHttp,
        Glue.BatchGetPartitionHttp,
        Glue.UpdatePartitionHttp,
        Glue.BatchUpdatePartitionHttp,
        Glue.DeletePartitionHttp,
        Glue.BatchDeletePartitionHttp,
        Glue.PostLineageEventHttp,
        Glue.GetLineageNodeHttp,
        Glue.GetSystemTableHttp,
        Glue.UpdateSystemTableHttp,
        Glue.GetCatalogDiscoveryHttp,
        Glue.PutCatalogDiscoveryHttp,
        Glue.SearchAssetsHttp,
      ),
    ),
  ),
);
