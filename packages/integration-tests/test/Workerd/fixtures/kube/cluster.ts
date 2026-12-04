import * as Kubernetes from "@alchemy.run/kubernetes";
import * as WorkerdKubernetes from "@alchemy.run/workerd/Kubernetes";
import * as Layer from "effect/Layer";

/** The node port the suite's Worker is published on. */
export const API_NODE_PORT = 30688;

// Named from the stack and stage, with its registry and the Worker's node
// port on free host ports: the suite runs beside itself in other worktrees.
export const Kind = Kubernetes.LocalCluster("WorkerdKind", {
  registryPort: 0,
  kubeconfig: ".alchemy/test-workerd.kubeconfig",
  nodes: [
    {
      role: "control-plane",
      extraPortMappings: [{ containerPort: API_NODE_PORT, hostPort: 0 }],
    },
  ],
});

/** A Versity S3 Gateway on the cluster: the bucket the pool's pods share. */
export const Bucket = WorkerdKubernetes.VersityBucket("DefaultState", { cluster: Kind });

/** Two pods. */
export const Default = WorkerdKubernetes.DeploymentPool("Default", {
  cluster: Kind,
  replicas: 2,
  serviceType: "NodePort",
}).pipe(Layer.provide(Bucket));
