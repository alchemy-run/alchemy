/// <reference types="@cloudflare/workers-types" />

/**
 * The types `@cloudflare/workers-types` declares as globals and in the ambient
 * `cloudflare:*` modules, for the declarations that name them.
 *
 * They exist only where a project loads the Workers globals, which one that
 * only deploys does not. Each alias is the global where it exists, and its
 * `@ts-ignore` keeps the emitted declaration valid where it doesn't. It has to
 * be a doc comment on a one-line alias: declaration emit drops line comments
 * and `/// <reference types>`.
 *
 * Importing the same names from `@cloudflare/workers-types` is no substitute.
 * With `DOM` in `lib`, its `KVNamespace` isn't assignable to the global one, so
 * an async Worker couldn't hand `env.KV` to code typed with the globals.
 */

/** @ts-ignore */
export type Ai = globalThis.Ai;
/** @ts-ignore */
export type AiGateway = globalThis.AiGateway;
/** @ts-ignore */
export type AiGatewayLog = globalThis.AiGatewayLog;
/** @ts-ignore */
export type AiModels = globalThis.AiModels;
/** @ts-ignore */
export type AiModelsSearchObject = globalThis.AiModelsSearchObject;
/** @ts-ignore */
export type AiModelsSearchParams = globalThis.AiModelsSearchParams;
/** @ts-ignore */
export type AiOptions = globalThis.AiOptions;
/** @ts-ignore */
export type AiSearchInstance = globalThis.AiSearchInstance;
/** @ts-ignore */
export type AiSearchNamespace = globalThis.AiSearchNamespace;
/** @ts-ignore */
export type AnalyticsEngineDataset = globalThis.AnalyticsEngineDataset;
/** @ts-ignore */
export type Artifacts = globalThis.Artifacts;
/** @ts-ignore */
export type ArtifactsCommitMetadata = globalThis.ArtifactsCommitMetadata;
/** @ts-ignore */
export type ArtifactsCreateRepoResult = globalThis.ArtifactsCreateRepoResult;
/** @ts-ignore */
export type ArtifactsCreateTokenResult = globalThis.ArtifactsCreateTokenResult;
/** @ts-ignore */
export type ArtifactsErrorCode = globalThis.ArtifactsErrorCode;
/** @ts-ignore */
export type ArtifactsRepo = globalThis.ArtifactsRepo;
/** @ts-ignore */
export type ArtifactsRepoInfo = globalThis.ArtifactsRepoInfo;
/** @ts-ignore */
export type ArtifactsRepoListResult = globalThis.ArtifactsRepoListResult;
/** @ts-ignore */
export type ArtifactsTokenListResult = globalThis.ArtifactsTokenListResult;
/** @ts-ignore */
export type ArtifactsTreeEntry = globalThis.ArtifactsTreeEntry;
/** @ts-ignore */
export type ArtifactsTreeEntryType = globalThis.ArtifactsTreeEntryType;
/** @ts-ignore */
export type BrowserRun = globalThis.BrowserRun;
/** @ts-ignore */
export type D1Database = globalThis.D1Database;
/** @ts-ignore */
export type DispatchNamespace = globalThis.DispatchNamespace;
/** @ts-ignore */
export type DurableObjectBranded = globalThis.Rpc.DurableObjectBranded;
/** @ts-ignore */
export type DurableObjectNamespace<T = undefined> = globalThis.DurableObjectNamespace<T>;
/** @ts-ignore */
export type DynamicDispatchOptions = globalThis.DynamicDispatchOptions;
/** @ts-ignore */
export type Fetcher = globalThis.Fetcher;
/** @ts-ignore */
export type Flagship = globalThis.Flagship;
/** @ts-ignore */
export type Hyperdrive = globalThis.Hyperdrive;
/** @ts-ignore */
export type ImagesBinding = globalThis.ImagesBinding;
/** @ts-ignore */
export type KVNamespace = globalThis.KVNamespace;
/** @ts-ignore */
export type KVNamespaceListResult<K extends string> = globalThis.KVNamespaceListResult<unknown, K>;
/** @ts-ignore */
export type KVNamespacePutOptions = globalThis.KVNamespacePutOptions;
/** @ts-ignore */
export type MediaBinding = globalThis.MediaBinding;
/** @ts-ignore */
export type Pipeline = import("cloudflare:pipelines").Pipeline;
/** @ts-ignore */
export type PipelineRecord = import("cloudflare:pipelines").PipelineRecord;
/** @ts-ignore */
export type Queue<Body> = globalThis.Queue<Body>;
/** @ts-ignore */
export type R2Bucket = globalThis.R2Bucket;
/** @ts-ignore */
export type RateLimit = globalThis.RateLimit;
/** @ts-ignore */
export type SecretsStoreSecret = globalThis.SecretsStoreSecret;
/** @ts-ignore */
export type SendEmail = globalThis.SendEmail;
/** @ts-ignore */
export type Service<T = undefined> = globalThis.Service<T>;
/** @ts-ignore */
export type StreamBinding = globalThis.StreamBinding;
/** @ts-ignore */
export type WorkerLoader = globalThis.WorkerLoader;
/** @ts-ignore */
export type WorkerVersionMetadata = globalThis.WorkerVersionMetadata;
/** @ts-ignore */
export type WorkersModule = typeof import("cloudflare:workers");
/** @ts-ignore */
export type Workflow<Params> = globalThis.Workflow<Params>;
