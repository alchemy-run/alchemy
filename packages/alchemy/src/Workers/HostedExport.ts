/**
 * Static key under which a class a Worker can host (a Durable Object, a
 * `WorkerEntrypoint`) names the export it registers. A Worker that lists the
 * class reads it to see whether Construction exported it.
 */
export const HostedExport = "~alchemy/export";

export interface HostedExport {
  readonly [HostedExport]: string;
}
