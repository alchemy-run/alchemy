import type { MigrationSource } from "@alchemy.run/sql/Migrations";

/**
 * A binding in a Worker's `env`, as workerd's own configuration has it.
 * Capabilities record these on their host Worker; the pool the Worker runs
 * on writes them into its nodes' configuration.
 */
export type WorkerBinding =
  | WorkerBinding.PlainText
  | WorkerBinding.SecretText
  | WorkerBinding.Json
  | WorkerBinding.DurableObjectNamespace
  | WorkerBinding.KVNamespace
  | WorkerBinding.R2Bucket
  | WorkerBinding.D1
  | WorkerBinding.Queue
  | WorkerBinding.Workflow
  | WorkerBinding.AnalyticsEngine
  | WorkerBinding.Hyperdrive
  | WorkerBinding.MemoryCache
  | WorkerBinding.RateLimit
  | WorkerBinding.Service
  | WorkerBinding.WorkerLoader
  | WorkerBinding.Assets;

export declare namespace WorkerBinding {
  interface PlainText {
    type: "plain_text";
    name: string;
    text: string;
  }
  /** Read from the node's environment when it starts, never written to its configuration. */
  interface SecretText {
    type: "secret_text";
    name: string;
  }
  interface Json {
    type: "json";
    name: string;
    /** Any value JSON can hold. */
    json: unknown;
  }
  interface DurableObjectNamespace {
    type: "durable_object_namespace";
    name: string;
    className: string;
    /** The Worker that hosts the class, when it is not this one. */
    scriptName?: string | undefined;
    /** @default "sqlite" */
    storage?: "sqlite" | "legacy-kv" | undefined;
  }
  interface KVNamespace {
    type: "kv_namespace";
    name: string;
    namespace: string;
  }
  interface R2Bucket {
    type: "r2_bucket";
    name: string;
    bucket: string;
  }
  interface D1 {
    type: "d1";
    name: string;
    database: string;
    /** The migrations the database declared, applied by the pool that serves it. */
    migrations?:
      | {
          dir: string;
          table?: string | undefined;
          source?: MigrationSource | undefined;
        }
      | undefined;
  }
  interface Queue {
    type: "queue";
    name: string;
    queue: string;
  }
  interface Workflow {
    type: "workflow";
    name: string;
    workflowName: string;
    className: string;
  }
  interface AnalyticsEngine {
    type: "analytics_engine";
    name: string;
    /** The Worker of the pool each data point is forwarded to. */
    service: string;
  }
  interface Hyperdrive {
    type: "hyperdrive";
    name: string;
    host: string;
    port: number;
    database: string;
    user: string;
    scheme: string;
    /** The Worker's secret binding that holds the password. */
    passwordBinding: string;
  }
  interface MemoryCache {
    type: "memory_cache";
    name: string;
    /** Workers that name the same id share one cache on each instance. */
    id: string;
    maxKeys: number;
    maxValueSize: number;
    maxTotalValueSize: number;
  }
  interface RateLimit {
    type: "ratelimit";
    name: string;
    namespace: string;
    limit: number;
    /** Seconds: 10 or 60. */
    period: number;
  }
  interface Service {
    type: "service";
    name: string;
    /** The name of the Worker called. */
    service: string;
    entrypoint?: string | undefined;
    props?: Json | undefined;
  }
  interface WorkerLoader {
    type: "worker_loader";
    name: string;
    id?: string | undefined;
  }
  interface Assets {
    type: "assets";
    name: string;
  }
}

/** How a queue's batches are delivered to the Worker that consumes it. */
export interface QueueConsumer {
  queue: string;
  maxBatchSize?: number | undefined;
  /** Seconds. */
  maxBatchTimeout?: number | undefined;
  maxRetries?: number | undefined;
  /** Seconds. */
  retryDelay?: number | undefined;
  maxConcurrency?: number | undefined;
  deadLetterQueue?: string | undefined;
}

/** What a Workflow class a Worker hosts is configured with. */
export interface WorkflowSettings {
  /** The Workflow's name. */
  name: string;
  /** The exported class that extends `WorkflowEntrypoint`. */
  className: string;
  /** Step limit. */
  steps?: number | undefined;
  retention?: { success?: string | number; error?: string | number } | undefined;
}

/** Data capabilities attach to the Worker they are bound in. */
export interface WorkerBindingContract {
  bindings?: WorkerBinding[];
  env?: Record<string, any>;
  crons?: string[];
  queueConsumers?: QueueConsumer[];
  workflows?: WorkflowSettings[];
}
