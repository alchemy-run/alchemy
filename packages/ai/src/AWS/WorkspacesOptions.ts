/**
 * Options shared by the AWS `AI.Workspaces` Layers.
 *
 * @module
 */

/** Options of the AWS workspaces Layers. */
export interface WorkspacesOptions {
  /**
   * Where the file system is mounted. Each sandbox works in a directory of
   * its own under it. On AgentCore and Lambda it must be under `/mnt/`.
   * @default "/mnt/workspaces"
   */
  readonly path?: string;
}
