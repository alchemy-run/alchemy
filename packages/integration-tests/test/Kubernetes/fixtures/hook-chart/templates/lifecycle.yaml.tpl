apiVersion: v1
kind: ConfigMap
metadata:
  name: app
data:
  payload: {{ .Values.payload | quote }}
---
# All four dependencies intentionally have the same name/weight (as in NGF).
apiVersion: v1
kind: ServiceAccount
metadata:
  name: cert-generator
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: cert-generator
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
rules: []
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: cert-generator
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: Role, name: cert-generator }
subjects: [{ kind: ServiceAccount, name: cert-generator }]
---
# A higher kind/name would sort after the Job absent its negative weight.
apiVersion: v1
kind: ConfigMap
metadata:
  name: priority
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "-5"
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
data: { prerequisite: "yes" }
---
apiVersion: batch/v1
kind: Job
metadata:
  name: cert-generator
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    {{- if .Values.fail }}
    helm.sh/hook-delete-policy: hook-failed
    {{- end }}
    purpose: {{ ternary "upgrade" "install" .Release.IsUpgrade }}
spec:
  backoffLimit: 0
  template:
    metadata:
      annotations: { test-input: {{ .Values.payload | quote }} }
    spec:
      serviceAccountName: cert-generator
      restartPolicy: Never
      containers:
        - name: hook
          image: {{ .Values.image }}
          command: ["/usr/local/bin/kube-proxy"]
          args: [{{ ternary "--intentionally-unknown-flag" "--version" (default false .Values.fail) | quote }}]
          volumeMounts: [{ name: prerequisite, mountPath: /proof }]
      volumes: [{ name: prerequisite, configMap: { name: priority } }]
---
# A real Pod in both post phases must finish, after the normal write.
apiVersion: v1
kind: Pod
metadata:
  name: after-write
  annotations:
    helm.sh/hook: post-install,post-upgrade,pre-delete
spec:
  restartPolicy: Never
  containers:
    - name: hook
      image: {{ .Values.image }}
      command: ["/usr/local/bin/kube-proxy"]
      args: ["--version"]
      volumeMounts: [{ name: app, mountPath: /proof }]
  volumes: [{ name: app, configMap: { name: app } }]
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: post-delete-{{ .Release.Namespace }}
  namespace: default
  annotations:
    helm.sh/hook: post-delete
data:
  payload: {{ .Values.payload | quote }}
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: unsupported
  annotations:
    helm.sh/hook: test,pre-rollback

{{- if or (eq .Values.conflict "custom") (eq .Values.conflict "malformed-crd") }}
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: { name: examples.hooks.example.org }
spec:
  group: hooks.example.org
  names: { kind: Example, plural: examples }
  scope: {{ ternary "Bogus" "Cluster" (eq .Values.conflict "malformed-crd") }}
  versions:
    - name: v1
      served: true
      storage: true
      schema: { openAPIV3Schema: { type: object } }
---
apiVersion: hooks.example.org/v1
kind: Example
metadata: { name: sample, namespace: phantom-a }
---
apiVersion: hooks.example.org/v1
kind: Example
metadata: { name: sample, namespace: phantom-b, annotations: { helm.sh/hook: pre-install } }
{{- else if eq .Values.conflict "cluster" }}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: permissions, namespace: phantom-a }
rules: []
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: permissions, namespace: phantom-b, annotations: { helm.sh/hook: pre-install } }
rules: []
{{- else if .Values.conflict }}
---
apiVersion: autoscaling/v1
kind: HorizontalPodAutoscaler
metadata:
  name: scale
  {{- if eq .Values.conflict "two-hooks" }}
  annotations: { helm.sh/hook: pre-install }
  {{- end }}
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: app }
  maxReplicas: 3
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: scale
  annotations: { helm.sh/hook: pre-install }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: app }
  maxReplicas: 3
{{- end }}
