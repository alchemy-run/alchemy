import * as Kubernetes from "@alchemy.run/kubernetes";
import * as WorkerdKubernetes from "@alchemy.run/workerd/Kubernetes";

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

/** Two pods, with a RustFS store of the pool's own as the cluster's bucket. */
export const Default = WorkerdKubernetes.DeploymentPool("Default", {
  cluster: Kind,
  replicas: 2,
  serviceType: "NodePort",
});
