{{- define "job" }}
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: hook
          image: {{ .image }}
          command: ["/usr/local/bin/kube-proxy", {{ .flag | default "--version" | quote }}]
          volumeMounts: [{ name: needs, mountPath: /needs }]
      volumes: [{ name: needs, configMap: { name: {{ .needs }} } }]
{{- end }}
# The Jobs below mount this, so they can't start until it exists.
apiVersion: v1
kind: ConfigMap
metadata:
  name: settings
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "-5"
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
data: { ready: "yes" }
{{- if .Values.widgets }}
---
apiVersion: hooks.alchemy.test/v1
kind: Widget
metadata:
  name: from-hook
  annotations:
    helm.sh/hook: pre-install
{{- end }}
---
# Weight decides the order, not the name.
apiVersion: batch/v1
kind: Job
metadata:
  name: z-prepare
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "-1"
{{- template "job" (dict "image" .Values.image "needs" "settings") }}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    payload: {{ .Values.payload | quote }}
{{- template "job" (dict "image" .Values.image "needs" "settings" "flag" (eq .Values.migrate "fail" | ternary "--no-such-flag" "--version")) }}
      {{- if eq .Values.migrate "hang" }}
      nodeSelector: { hooks.alchemy.test/no-such-node: "true" }
      {{- end }}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: a-verify
  annotations:
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "10"
    helm.sh/hook-delete-policy: before-hook-creation,hook-failed
{{- template "job" (dict "image" .Values.image "needs" "settings") }}
---
# The Job's TTL removes it as soon as it finishes.
apiVersion: batch/v1
kind: Job
metadata:
  name: short-lived
  annotations:
    helm.sh/hook: post-install,post-upgrade
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
spec:
  ttlSecondsAfterFinished: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: hook
          image: {{ .Values.image }}
          command: ["/usr/local/bin/kube-proxy", "--version"]
---
# Mounts an ordinary object, so it can only finish after the chart is applied.
apiVersion: v1
kind: Pod
metadata:
  name: after-apply
  annotations:
    helm.sh/hook: post-install,post-upgrade
spec:
  restartPolicy: Never
  containers:
    - name: hook
      image: {{ .Values.image }}
      command: ["/usr/local/bin/kube-proxy", "--version"]
      volumeMounts: [{ name: app, mountPath: /app }]
  volumes: [{ name: app, configMap: { name: app } }]
---
# Mounts an ordinary object, so it can only finish before the chart is deleted.
apiVersion: batch/v1
kind: Job
metadata:
  name: before-delete
  annotations:
    helm.sh/hook: pre-delete
{{- template "job" (dict "image" .Values.image "needs" "app") }}
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: after-delete
  annotations:
    helm.sh/hook: post-delete
data:
  payload: {{ .Values.payload | quote }}
---
apiVersion: v1
kind: Pod
metadata:
  generateName: smoke-
  annotations:
    helm.sh/hook: test
spec:
  containers: [{ name: test, image: {{ .Values.image }} }]
