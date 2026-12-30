apiVersion: v1
kind: ConfigMap
metadata:
  name: app
data:
  payload: {{ .Values.payload | quote }}
{{- if .Values.widgets }}
---
apiVersion: hooks.alchemy.test/v1
kind: Widget
metadata:
  name: ordinary
{{- end }}
