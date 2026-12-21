{{- define "dbildungs-iam-server-keycloak-external-data-secret-name" -}}
{{- default .Values.keycloakExternalDataMicroserviceAuth.secretName .Values.keycloakExternalDataMicroserviceAuth.existingSecret -}}
{{- end -}}

{{- define "dbildungs-iam-server-keycloak-external-data-backend-envs" }}
{{- $secretName := include "dbildungs-iam-server-keycloak-external-data-secret-name" . }}
- name: DB_SECRET
  valueFrom:
    secretKeyRef:
        name: {{ $secretName | quote }}
        key: db-password
- name: DB_USERNAME
  valueFrom:
    secretKeyRef:
        name: {{ $secretName | quote }}
        key: db-username
- name: DB_HOST
  valueFrom:
    secretKeyRef:
        name: {{ $secretName | quote }}
        key: db-host
- name: DB_CLIENT_URL
  value: "postgres://$(DB_HOST)/"
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
        name: {{ $secretName | quote }}
        key: redis-password
- name: INTERNAL_COMMUNICATION_API_KEY
  valueFrom:
    secretKeyRef:
        name: {{ $secretName | quote }}
        key: internal-communication-api-key
{{- end}}
