# Temporal Self-Hosted en MAS.3 (Docker local y Railway)

Este proyecto utiliza **Temporal** para ejecutar de forma duradera:
- El agrupamiento (debounce) y retardo humanizado de mensajes entrantes (`chatDebounceWorkflow`).
- Los flujos de automatización comercial disparados por eventos (`eventAutomationWorkflow`).

---

## 1. Desarrollo Local con Docker

Levanta Postgres de Temporal, Temporal Server (`localhost:7233`) y la Web UI (`http://localhost:8080`):

```bash
docker compose -f docker-compose.temporal.yml up -d
```

En `.env` configura:

```env
USE_TEMPORAL_WORKFLOWS=true
TEMPORAL_ADDRESS=localhost:7233
TEMPORAL_NAMESPACE=default
TEMPORAL_TASK_QUEUE=mas3-core-queue
```

En dos terminales dentro de `Chat-M3/`:

```bash
# Terminal 1: API Express
npm run dev

# Terminal 2: Temporal Worker (compilado o en watch mode)
npm run dev:temporal-worker
```

---

## 2. Despliegue en Railway (Self-Hosted)

Recomendación de topología en un mismo proyecto de Railway (usando red privada `*.railway.internal`):

1. **Servicio 1 — `temporal-postgres`:**
   - Base de datos PostgreSQL dedicada para el estado interno de Temporal (separada de Supabase).
2. **Servicio 2 — `temporal-server`:**
   - Imagen Docker: `temporalio/auto-setup:latest`.
   - Variables: `DB=postgres12`, `DB_PORT=5432`, `POSTGRES_SEEDS=<host_interno_postgres>`, `POSTGRES_USER`, `POSTGRES_PWD`.
   - Exponer puerto interno gRPC `7233`.
3. **Servicio 3 — `temporal-ui` (opcional pero recomendado):**
   - Imagen Docker: `temporalio/ui:latest`.
   - Variable: `TEMPORAL_ADDRESS=<temporal-server.railway.internal>:7233`.
   - Puerto HTTP `8080`.
4. **Servicio 4 — `chat-m3-api` (API Express):**
   - Build: `npm install && npm run build:engine`
   - Start: `npm start`
   - Variables: `USE_TEMPORAL_WORKFLOWS=true`, `TEMPORAL_ADDRESS=<temporal-server.railway.internal>:7233`, `TEMPORAL_NAMESPACE=default`, `TEMPORAL_TASK_QUEUE=mas3-core-queue`.
5. **Servicio 5 — `chat-m3-temporal-worker` (Worker dedicado, mismo repo):**
   - Build: `npm install && npm run build:engine`
   - Start: `npm run worker:temporal`
   - Mismas variables de entorno que `chat-m3-api`.

> Si deseas regresar temporalmente al comportamiento anterior en memoria sin redeploy, cambia `USE_TEMPORAL_WORKFLOWS=false` en las variables del servicio API.
