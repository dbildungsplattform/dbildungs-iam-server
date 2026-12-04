{{- define "dbildungs-iam-server-keycloak-external-data-backend-envs" }}
- name: DB_SECRET
  valueFrom:
    secretKeyRef:
        name: {{ default .Values.keycloakExternalDataMicroserviceAuth.existingSecret .Values.keycloakExternalDataMicroserviceAuth.secretName }}
        key: db-password
- name: DB_USERNAME
  valueFrom:
    secretKeyRef:
        name: {{ default .Values.keycloakExternalDataMicroserviceAuth.existingSecret .Values.keycloakExternalDataMicroserviceAuth.secretName }}
        key: db-username
- name: DB_HOST
  valueFrom:
    secretKeyRef:
        name: {{ default .Values.keycloakExternalDataMicroserviceAuth.existingSecret .Values.keycloakExternalDataMicroserviceAuth.secretName }}
        key: db-host
- name: DB_CLIENT_URL
  value: "postgres://$(DB_HOST)/"
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
        name: {{ default .Values.keycloakExternalDataMicroserviceAuth.existingSecret .Values.keycloakExternalDataMicroserviceAuth.secretName }}
        key: redis-password
- name: INTERNAL_COMMUNICATION_API_KEY
  valueFrom:
    secretKeyRef:
        name: {{ default .Values.keycloakExternalDataMicroserviceAuth.existingSecret .Values.keycloakExternalDataMicroserviceAuth.secretName }}
        key: internal-communication-api-key
{{- end}}
