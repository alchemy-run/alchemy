import * as Binding from "./Binding.ts";

const TypeId = "Cloudflare.Workers.FederatedCredential" as const;
type TypeId = typeof TypeId;

/** @see https://developers.cloudflare.com/workers/configuration/federated-credentials/aws/ */
export type FederatedCredentialProps = {
  provider: "aws";
  /** IAM role to assume, such as `arn:aws:iam::123456789012:role/orders-worker`. */
  roleArn: string;
  /** AWS region of the STS endpoint the role is assumed in, such as `us-east-1`. */
  region: string;
};

export type FederatedCredentialBinding = Binding.Binding<
  FederatedCredential["key"],
  never,
  FederatedCredential
> &
  FederatedCredentialProps;

/**
 * A `federated_credentials` binding: Cloudflare exchanges a short-lived OIDC token for the deployed Worker for
 * provider credentials and attaches them to requests made through the binding, outside the Worker.
 *
 * **Example:** Call AWS without IAM access keys
 * ```typescript
 * Cloudflare.Worker("Api", {
 *   main: "./src/worker.ts",
 *   env: {
 *     AWS: Cloudflare.Workers.FederatedCredential("AWS", {
 *       provider: "aws",
 *       roleArn: "arn:aws:iam::123456789012:role/orders-worker",
 *       region: "us-east-1",
 *     }),
 *   },
 * });
 * ```
 *
 * @see https://developers.cloudflare.com/workers/configuration/federated-credentials/
 */
export interface FederatedCredential extends Binding.Service<FederatedCredential, TypeId, never> {
  (name: string, props: FederatedCredentialProps): FederatedCredentialBinding;
}

export const FederatedCredential = Binding.Service<FederatedCredential, FederatedCredentialProps>({
  id: TypeId,
  defaultName: "FEDERATED_CREDENTIAL",
  parse: (name: string, props: FederatedCredentialProps) => ({ name, ...props }),
  toWorkerBinding: (binding) => ({
    type: "federated_credential",
    name: binding.name,
    provider: binding.provider,
    roleArn: binding.roleArn,
    region: binding.region,
  }),
});

export const isFederatedCredential = (value: unknown): value is FederatedCredentialBinding =>
  Binding.isBinding(value) && value.kind === TypeId;
