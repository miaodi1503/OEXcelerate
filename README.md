# OEXcelerate MAF

OEXcelerate is a multi-agent workflow that produces **Operational Excellence (OE) documents** from a user request, multi-turn conversation, and uploaded reference files. It uses **Microsoft Foundry** for model hosting and the **Responses protocol**, **Azure App Service** for the web tier and AG-UI translator, and **Azure Blob Storage** for reference documents.

---

## Table of Contents

1. [What it includes](#what-it-includes)
2. [Multi-agent system and workflow orchestration](#multi-agent-system-and-workflow-orchestration)
3. [Technical design](#technical-design)
4. [Languages and frameworks](#languages-and-frameworks)
5. [Repository layout](#repository-layout)
6. [Prerequisites](#prerequisites)
7. [Configuration](#configuration)
8. [Provisioning](#provisioning)
9. [Deploying](#deploying)
10. [Local development](#local-development)
11. [Operations and troubleshooting](#operations-and-troubleshooting)

---

## What it includes

| Component | File(s) | Purpose |
|---|---|---|
| **Hosted workflow** | `app_hosted.py`, `agents/*.py` | The multi-agent OE-document workflow exposed through the Foundry **Responses** protocol. |
| **AG-UI translator** | `app_agui.py` | Stateless FastAPI edge that speaks the **AG-UI** protocol to the browser and forwards each run to the hosted workflow via APIM/Foundry. |
| **Web application** | `ui/` | React frontend with a Node.js **backend-for-frontend (BFF)**. Handles drag-and-drop file uploads, Entra authentication, and same-origin AG-UI proxying. |
| **DevUI runner** | `app_devui.py` | Local Agent Framework DevUI for debugging the workflow. Does not include the custom upload panel. |
| **Infrastructure** | `infra/main.bicep`, `infra/main.json`, `azure.yaml` | Bicep/ARM templates for App Service, App Service Plan, Foundry project, Storage, Container Registry, and RBAC. |

---

## Multi-agent system and workflow orchestration

The workflow is implemented in `agents/workflow.py` as a directed graph of **Executors**. Each Executor is a phase of the OE-document authoring process. The workflow is stateless across turns; persistent state is encoded as hidden `STATE` markers in the assistant message stream and re-read on every request. Foundry's native message threading delivers the full conversation on each turn.

### Agents

| Agent | Prompt | Responsibility |
|---|---|---|
| **Analysis Agent** | `prompts/analysis_prompt.md` | Reviews reference files and conversation history, decides whether information is sufficient, and asks targeted follow-up questions when it is not. |
| **Writer Agent** | `prompts/writer_prompt.md` | Composes the OE document draft from the collected context, predefined structure, and writing guidelines. |
| **Reviewer Agent** | `prompts/reviewer_prompt.md` | Evaluates the draft against quality criteria and returns concrete refinement guidance. |
| **Router Agent** | `prompts/router_prompt.md` | Optional triage agent with per-user memory access (`agents/router.py`). |

### Workflow DAG

```text
InputExecutor (ingress)
    │
    ▼
┌─────────────┐
│  Analysis   │── asks user questions ──► (end turn)
└──────┬──────┘        │ info sufficient / max rounds
       │                ▼
       │            Writer
       │                │
       │                ▼
       │            Reviewer
       │            /        \
       │   needs rework      approved / max rewrites
       │      │                  │
       │      ▼                  ▼
       │   Writer (loop)    UserReview
       │   ≤ MAX_REWRITES   /           \
       │                confirm      refine
       │                  │            │
       │                  ▼            ▼
       │                 PDF      InputExecutor
       │                  │
       │                  ▼
       │           PDF placeholder
       │           (replace with real generator)
```

### Workflow controls

| Control | Default | Purpose |
|---|---|---|
| `MAX_INFO_ROUNDS` | 5 | Maximum Analysis-driven information-collection rounds. |
| `MAX_REWRITES` | 2 | Maximum automated Writer/Reviewer revision cycles. |
| `ANSWER_STREAM_DELAY_SECONDS` | 0.02 | Artificial delay between streamed answer chunks (set `0` for fastest streaming). |
| `WORKFLOW_PROGRESS_MARKERS` | `true` | Emit progress sentinels for the custom UI. Set `false` for DevUI. |

### Reference files

At the start of every turn, `InputExecutor` loads the contents of the user-selected Azure Blob Storage container into the agent context. Files are read with `DefaultAzureCredential` (managed identity in Azure, `az login` locally). The UI encodes the selected container in a hidden `REFERENCE_CONTAINER` marker in the user message.

### Conversation continuity

- **Hosted / cloud**: Foundry threads the full message history into every `POST /responses` call. The AG-UI translator is stateless and simply forwards each run.
- **DevUI / local**: `conversation/compaction.py` provides MAF history providers because DevUI accumulates history locally rather than using Foundry threading.

---

## Technical design

### End-to-end request path

```text
Browser (React + @ag-ui/client)
    │
    ▼
Same-origin POST /oexcelerate
    │
    ▼
Node BFF (ui/server/index.mjs)
    • Serves static React bundle
    • Manages Entra sign-in (confidential client, server-side tokens)
    • Proxies AG-UI SSE to upstream, injecting user token server-side
    • Handles /upload to Blob Storage with managed identity
    │
    ▼
AG-UI translator (app_agui.py) — FastAPI, AG-UI ⇄ Responses
    • Managed-identity bearer token to APIM/Foundry
    • CORS for allowed browser origins
    │
    ▼
Foundry Responses endpoint → Hosted workflow (app_hosted.py)
    • ResponsesHostServer
    • Per-request user isolation from x-agent-user-isolation-key
    │
    ▼
Multi-agent workflow (agents/workflow.py)
    • Analysis → Writer → Reviewer → UserReview → PDF
```

### Key design decisions

- **Backend-for-frontend (BFF)**: All auth tokens and storage credentials stay server-side. The browser is same-origin and token-free, which mitigates XSS token theft.
- **Secret-less auth**: The BFF authenticates to Entra with a **federated credential** backed by the App Service managed identity. No client secrets are stored in configuration.
- **Citation proxy**: Foundry citation tokens resolve to private blob URLs. The BFF fetches the PDF bytes with the managed identity and streams them back same-origin; no SAS reaches the browser.
- **Stateless workflow**: No durable thread store is required in production because Foundry owns conversation threading.
- **Per-user memory scoping**: `utils/user_scope.py` resolves the caller's isolation key per request via a `ContextVar`, keeping memory namespaces private.

### Azure resources

| Resource | Purpose |
|---|---|---|
| Azure AI Foundry project (`Microsoft.CognitiveServices/accounts/projects`) | Hosts the `oexcelerateWorkflow` agent and model deployment. |
| Azure AI Services account | Provides the OpenAI model endpoint and Document Intelligence. |
| Azure Blob Storage | Stores uploaded reference files and raw KB documents. |
| Azure Container Registry | Stores the hosted-agent container image. |
| Azure App Service (Linux, Node 22) — `foundry-demo-ui-001` | Hosts the React UI and Node BFF. |
| Azure App Service (Linux, Python 3.12) — `foundry-demo-agui-001` | Hosts the AG-UI translator. |
| Azure App Service Plan (B1) | Shared plan for both App Services. |

---

## Languages and frameworks

### Backend

- **Python 3.12**
- **Agent Framework** (`agent-framework-core`, `agent-framework-foundry`, `agent-framework-foundry-hosting`, `agent-framework-ag-ui`, `agent-framework-devui`)
- **FastAPI** + **Uvicorn** for the AG-UI translator
- **azure-ai-agentserver-responses** for the hosted Responses server
- **Azure Identity** (`DefaultAzureCredential`, managed identity)
- **Azure Storage Blob** for reference-file loading and uploads
- **OpenAI Python SDK** for the APIM/Responses client in the translator

### Frontend

- **TypeScript**
- **React 18**
- **Vite 5** (build tool)
- **@ag-ui/client** for AG-UI protocol communication
- **Express 4** for the BFF
- **@azure/msal-node** for confidential-client Entra sign-in
- **@azure/storage-blob** for server-side uploads

### Infrastructure

- **Bicep** / ARM (`infra/main.bicep`, `infra/main.json`)
- **Azure Developer CLI (`azd`)** for provisioning and deployment (`azure.yaml`)

---

## Repository layout

```text
.
├── agents/                 # Multi-agent workflow
│   ├── base.py             # AgentFactory, prompt loader, scoped memory provider
│   ├── analysis.py         # Analysis agent builder
│   ├── writer.py           # Writer agent builder
│   ├── reviewer.py         # Reviewer agent builder
│   ├── router.py           # Router/triage agent builder
│   ├── workflow.py         # Workflow DAG and executors
│   └── workflow_template.py
├── app_hosted.py           # Foundry hosted-agent entry point (Responses protocol)
├── app_agui.py             # AG-UI translator (FastAPI)
├── app_devui.py            # Local DevUI entry point
├── azure.yaml              # azd service definitions
├── requirements.txt        # Python dependencies
├── infra/                  # Bicep / ARM infrastructure
│   ├── main.bicep
│   ├── main.json
│   └── modules/
│       ├── app_service_node.bicep      # UI App Service
│       ├── app_service_python.bicep    # AG-UI translator App Service
│       ├── container_registry.bicep
│       └── foundry.bicep
├── ui/                     # React + Node BFF
│   ├── package.json
│   ├── vite.config.ts
│   ├── server/index.mjs    # Express BFF
│   └── src/
│       ├── App.tsx         # Main UI with upload panel
│       ├── agui.ts         # AG-UI client factory
│       ├── auth.ts         # Entra auth helpers
│       └── chat/           # Chat components
├── prompts/                # Agent prompts
│   ├── analysis_prompt.md
│   ├── writer_prompt.md
│   └── reviewer_prompt.md
├── conversation/           # Local history/compaction providers for DevUI
├── storage/                # Data models for session persistence
├── utils/                  # Shared helpers (user_scope.py)
├── provision.ps1           # End-to-end provisioning helper (KB + memory)
├── .env.example            # Root environment template
└── ui/.env.example         # Frontend Vite environment template
```

---

## Prerequisites

- **Python 3.12+**
- **Node.js 20+**
- **Azure Developer CLI (`azd`)** installed and authenticated
- **Azure CLI** installed and authenticated
- Azure subscription with permission to create resource groups and role assignments
- A virtual environment with Python dependencies installed:

```powershell
python -m venv oexcelerate
& .\oexcelerate\Scripts\Activate.ps1
pip install -r requirements.txt
```

- Node dependencies for the UI:

```powershell
cd ui
npm install
```

---

## Configuration

### Root `.env`

Copy `.env.example` to `.env` and fill in values. Most are populated automatically by `azd` after provisioning.

```powershell
copy .env.example .env
```

Key variables:

| Variable | Purpose |
|---|---|
| `AZURE_FOUNDRY_PROJECT_ENDPOINT` | Foundry project endpoint for local runs. |
| `AZURE_OPENAI_DEPLOYMENT` | Local model deployment name. |
| `AZURE_STORAGE_BLOB_ENDPOINT` / `AZURE_STORAGE_CONTAINER_NAME` | Storage for reference files. |
| `AZURE_SUBSCRIPTION_ID` / `AZURE_RESOURCE_GROUP` | Azure context for provisioning. |

The BFF in production reads the same values from **App Service application settings**, not from `.env`.

### UI `.env`

Copy `ui/.env.example` to `ui/.env` for Vite-only local development:

```powershell
copy ui/.env.example ui/.env
```

| Variable | Purpose |
|---|---|
| `VITE_AGUI_URL` | Direct AG-UI translator URL for local dev, e.g. `http://localhost:8090/oexcelerate`. |

### App Service application settings (UI)

The BFF expects these settings when deployed:

| Setting | Value |
|---|---|
| `UPSTREAM_AGUI_URL` | URL of the AG-UI translator, e.g. `https://foundry-demo-agui-001.azurewebsites.net/oexcelerate`. |
| `AZURE_STORAGE_ACCOUNT_URL` | Blob endpoint, e.g. `https://<account>.blob.core.windows.net/`. |
| `AZURE_STORAGE_CONTAINER_NAME` | Default container for uploads. |
| `AZURE_STORAGE_ALLOWED_CONTAINERS` | Comma-separated allowlist of containers the UI may write to. |
| `AUTH_ENABLED` | `true` or `false`. |
| `WEB_CLIENT_ID` / `AUTH_AUTHORITY` / `GATEWAY_SCOPE` | Required only when `AUTH_ENABLED=true`. |

### App Service application settings (AG-UI translator)

| Setting | Value |
|---|---|
| `AGUI_UPSTREAM_BASE_URL` | Foundry/APIM API root (no trailing `/responses`). |
| `AGUI_UPSTREAM_MODEL` | `oexcelerateWorkflow` |
| `AGUI_UPSTREAM_API_VERSION` | `v1` |
| `AGUI_UPSTREAM_SCOPE` | `https://ai.azure.com/.default` |
| `ALLOWED_ORIGINS` | Comma-separated list of allowed UI origins. |

---

## Provisioning

### Scenario 1: Create all Azure resources from scratch

```powershell
azd auth login
azd up --no-prompt
```

`azd up` runs `azd provision` and `azd deploy` together. The `postprovision` hook in `azure.yaml` refreshes `.env`:

```powershell
azd env get-values > .env
```

If you also want the full knowledge-base and memory-store data-plane setup, run:

```powershell
.\provision.ps1
```

Options:

```powershell
.\provision.ps1 -KbDocsPath .\data      # use custom documents
.\provision.ps1 -SkipAzdUp              # skip infra, run data-plane only
```

### Scenario 2: Use existing Azure resources

```powershell
azd env select <existing-environment>
azd env set AZURE_SUBSCRIPTION_ID "<subscription-id>"
azd env set AZURE_RESOURCE_GROUP "<resource-group-name>"
azd env set AZURE_LOCATION "eastus"

# Reuse existing RBAC assignments to avoid duplicates
azd env set createRoleAssignments false
azd env set existingFoundryUserRoleAssignmentId "<id>"
azd env set existingProjectOpenAiUserRoleAssignmentId "<id>"
azd env set existingStorageBlobDataContributorRoleAssignmentId "<id>"

azd env get-values > .env
azd provision --preview
```

If the preview is correct:

```powershell
azd provision
```

---

## Deploying

The `azure.yaml` services:

- `agui-translator` — Python AG-UI translator on App Service
- `oexcelerate-workflow` — Foundry hosted agent (container)
- `ui` — React + Node BFF on App Service

### First deployment

```powershell
azd provision
azd deploy
```

### Redeploy after code changes

All services:

```powershell
azd deploy
```

Single service:

```powershell
azd deploy agui-translator
azd deploy ui
```

### Verify deployments

AG-UI translator health:

```powershell
Invoke-WebRequest "https://foundry-demo-agui-001.azurewebsites.net/health" -UseBasicParsing
```

UI health:

```powershell
Invoke-WebRequest "https://foundry-demo-ui-001.azurewebsites.net/" -UseBasicParsing
```

Open the UI:

```powershell
Start-Process "https://foundry-demo-ui-001.azurewebsites.net/"
```

---

## Local development

### Run the workflow with DevUI

```powershell
& .\oexcelerate\Scripts\Activate.ps1
python app_devui.py
```

Open `http://127.0.0.1:8090`. This is useful for agent/workflow debugging but does not include the custom upload panel.

### Run the AG-UI translator locally

```powershell
$env:AGUI_UPSTREAM_BASE_URL = "https://<your-foundry-or-apim-root>"
$env:AGUI_UPSTREAM_MODEL = "oexcelerateWorkflow"
$env:AGUI_UPSTREAM_API_VERSION = "v1"
$env:AGUI_UPSTREAM_SCOPE = "https://ai.azure.com/.default"
python app_agui.py
```

It serves AG-UI at `http://localhost:8090/oexcelerate`.

### Run the custom web UI locally

```powershell
cd ui
npm install
npm run build
npm run start:local   # loads ../.env
```

Open `http://localhost:8080`. Drag files into the **Reference files** panel, optionally enter a permitted container name, click **Upload files**, then chat.

For Vite hot-reload development:

```powershell
cd ui
npm run dev
```

Configure `VITE_AGUI_PROXY_TARGET` and `VITE_UPLOAD_PROXY_TARGET` in `ui/.env` to proxy AG-UI and upload requests.

### Build verification

```powershell
cd ui
npm run build
```

---

## Operations and troubleshooting

### Common issues

| Symptom | Likely cause | Fix |
|---|---|---|
| UI returns `503` / `hostingstart.html` only | `WEBSITE_RUN_FROM_PACKAGE=1` + `SCM_DO_BUILD_DURING_DEPLOYMENT=true` conflict | Remove `WEBSITE_RUN_FROM_PACKAGE` from the UI App Service settings; ensure `SCM_DO_BUILD_DURING_DEPLOYMENT=true`. |
| Build fails with `tsc: not found` | `NODE_ENV=production` set as an app setting causes Oryx to skip `devDependencies` | Remove `NODE_ENV=production` from app settings; set it in the startup command (`NODE_ENV=production npm start`). |
| `Cannot find package 'express'` at runtime | Build produced artifacts but production dependencies were pruned | Same as above; allow Oryx to install all dependencies during build. |
| AG-UI translator returns CORS errors | `ALLOWED_ORIGINS` does not include the UI origin | Update the `ALLOWED_ORIGINS` app setting on `foundry-demo-agui-001`. |
| Uploads fail with 500 | BFF identity lacks Storage Blob Data Contributor | Assign the role to the UI App Service managed identity on the storage account. |

### Restart an App Service

```powershell
az webapp restart --resource-group rg-oexelerate --name foundry-demo-ui-001
az webapp restart --resource-group rg-oexelerate --name foundry-demo-agui-001
```

### View App Service logs

```powershell
az webapp log tail --resource-group rg-oexelerate --name foundry-demo-ui-001
az webapp log tail --resource-group rg-oexelerate --name foundry-demo-agui-001
```

### Important security notes

- Do **not** commit `.env`, `ui/.env`, or any files containing credentials.
- Do **not** set API keys or client secrets in App Service application settings unless required; prefer managed identity.
- Keep `AZURE_STORAGE_ALLOWED_CONTAINERS` restrictive so users cannot write to arbitrary containers.

## Provisioning

Use the provisioning flow that matches your Azure starting point.

### Scenario 1: create all Azure resources from scratch

Use this path when you do not already have the Foundry project, Storage account,
Search service, model deployments, or App Service resources.

```powershell
azd auth login
azd up --no-prompt
```

This project defines the Azure resources in `infra/main.bicep` and the
`postprovision` hook in `azure.yaml` refreshes `.env` automatically by running:

```powershell
azd env get-values > .env
```

If you also want the data-plane setup for the knowledge base and memory store,
run the repo helper script after provisioning:

```powershell
./provision.ps1
```

The helper script performs the full sequence:

1. activates the local virtual environment
2. runs `azd up` unless `-SkipAzdUp` is supplied
3. refreshes `.env` from the deployment outputs
4. uploads reference documents to Azure Blob Storage
5. creates the memory store, Search index, and knowledge base assets

You can point it at a different document folder when needed:

```powershell
./provision.ps1 -KbDocsPath .\data
./provision.ps1 -SkipAzdUp
```

### Scenario 2: use existing Azure resources

Use this path when the Azure resources already exist and you want to attach the
`azd` environment to those resources instead of recreating them. In this pattern,
you set the environment variables to the existing subscription, resource group,
and resource IDs, run a preview to confirm what would change, then run the actual
provisioning only if the plan is correct.

```powershell
azd env select <existing-environment>
azd env set AZURE_SUBSCRIPTION_ID "<subscription-id>"
azd env set AZURE_RESOURCE_GROUP "<resource-group-name>"
azd env set AZURE_LOCATION "eastus"

# Reuse existing RBAC assignments instead of creating duplicates
azd env set createRoleAssignments false
azd env set existingFoundryUserRoleAssignmentId "<existing-foundry-role-assignment-id>"
azd env set existingProjectOpenAiUserRoleAssignmentId "<existing-project-role-assignment-id>"
azd env set existingStorageBlobDataContributorRoleAssignmentId "<existing-storage-role-assignment-id>"

# Refresh local config from the selected azd environment
azd env get-values > .env

# Preview the infrastructure plan before changing Azure resources
azd provision --preview
```

If the preview looks correct, run the real provisioning step:

```powershell
azd provision
```

After that, deploy the application code without recreating the infra:

```powershell
azd deploy
```

This is the preferred flow for existing Foundry projects, existing Search/
Storage resources, or any pre-provisioned Azure setup that is already wired to
this repo.

## Deploying

The repo includes multiple deployment targets defined in `azure.yaml`:

- `agui-translator` — Python service for the AG-UI translation layer
- `oexcelerate-workflow` — hosted workflow service
- `ui` — Node.js web app and BFF

### First deployment

```powershell
azd provision
azd deploy
```

This provisions any missing infrastructure and then deploys the application
services defined in the project.

### Redeploy after code changes

```powershell
azd deploy
```

For a single service:

```powershell
azd deploy agui-translator
azd deploy ui
```

### Deploy the AG-UI translator to App Service

The AG-UI translator is the Python FastAPI service defined in `app_agui.py` and deployed as the `agui-translator` service in `azure.yaml`. In a standard Azure deployment it runs on the backend App Service, while the React UI runs on the frontend App Service.

Recommended `azd` flow:

```powershell
cd C:\Users\Public\Di\OEXcelerate_MAF
azd deploy agui-translator
```

If the service resource is not yet associated with the `azd` deployment metadata, add the tag to the existing App Service first:

```powershell
az resource tag \
  --resource-group rg-oexelerate \
  --name app-backend-rp4drxvibd3wk \
  --resource-type Microsoft.Web/sites \
  --tags azd-service-name=agui-translator
```

Set the required runtime settings for the AG-UI translator on the backend App Service:

```powershell
az webapp config appsettings set \
  --resource-group rg-oexelerate \
  --name app-backend-rp4drxvibd3wk \
  --settings \
  SCM_DO_BUILD_DURING_DEPLOYMENT=true \
  WEBSITES_PORT=8090 \
  AGUI_UPSTREAM_BASE_URL="https://oefoundry.services.ai.azure.com/api/projects/proj-default" \
  AGUI_UPSTREAM_MODEL="oexcelerateWorkflow" \
  AGUI_UPSTREAM_API_VERSION="v1" \
  AGUI_UPSTREAM_SCOPE="https://ai.azure.com/.default" \
  ALLOWED_ORIGINS="https://app-frontend-rp4drxvibd3wk.azurewebsites.net,http://localhost:3000,http://127.0.0.1:3000"
```

### Zip deployment fallback for App Service

If `azd` publish metadata fails or the App Service build pipeline cannot retrieve the package result, deploy a zip package directly to the backend App Service. This is useful when the App Service already exists and you want to publish the Python app manually.

From the repo root:

```powershell
cd C:\Users\Public\Di\OEXcelerate_MAF

Compress-Archive `
  -Path ".\app_agui.py", ".\requirements.txt", ".\agents", ".\utils" `
  -DestinationPath ".\agui-package.zip" `
  -Force

az webapp deploy \
  --resource-group rg-oexelerate \
  --name app-backend-rp4drxvibd3wk \
  --src-path ".\agui-package.zip" \
  --type zip
```

After deployment, verify the service is running:

```powershell
Invoke-WebRequest "https://app-backend-rp4drxvibd3wk.azurewebsites.net/health"
```

This should return a JSON response similar to:

```json
{"status":"ok"}
```
### Change app service setup

If your Python app file is not named app/main.py, always set the App Service startup command explicitly.
az webapp config appsettings set `
  --resource-group rg-oexelerate `
  --name app-backend-rp4drxvibd3wk `
  --settings `
  WEBSITES_PORT=8090 `
  PORT=8090 `
  SCM_DO_BUILD_DURING_DEPLOYMENT=true

Also set the port explicitly
az webapp config set `
  --resource-group rg-oexelerate `
  --name app-backend-rp4drxvibd3wk `
  --startup-file "gunicorn -w 2 -k uvicorn.workers.UvicornWorker app_agui:app --bind=0.0.0.0:8090"

Validate by
Invoke-WebRequest "https://app-backend-rp4drxvibd3wk.azurewebsites.net/health"

### Local development does not replace deployment

Use the local app flows for debugging and rapid iteration:

```powershell
.\oexcelerate\Scripts\python.exe app_devui.py
```

and the custom UI / BFF locally with:

```powershell
cd ui
npm.cmd install
npm.cmd run build
npm.cmd run start:local
```

The Azure deployment path is still the one that uses the live `azd` environment,
App Service configuration, and cloud-hosted resources.

## Run the custom web UI (uploads supported)

The custom UI is the supported local experience for uploading documents. It
requires an AG-UI endpoint and uses the BFF's `/upload` route to write files to
Blob Storage without exposing storage credentials to the browser.

```powershell
cd ui
npm.cmd install
npm.cmd run build
npm.cmd run start:local
```

Open `http://localhost:8080`. Drag files into the **Reference files** panel (or
click it to browse), optionally enter a permitted Blob container, select
**Upload Files**, then submit the OE-document request in the chat.

For live frontend development, use `npm.cmd run dev`. Configure
`VITE_AGUI_PROXY_TARGET` and `VITE_UPLOAD_PROXY_TARGET` in `ui/.env` so Vite can
proxy the AG-UI and upload requests.

## Run the AG-UI translator locally

Set `AGUI_UPSTREAM_BASE_URL` to the API root of the APIM/Foundry Responses
endpoint (without `/responses`). Then start the translator:

```powershell
.\oexcelerate\Scripts\python.exe app_agui.py
```

It serves the AG-UI endpoint at `http://localhost:8090/oexcelerate` by default.
Set the UI's `UPSTREAM_AGUI_URL` (BFF) or `VITE_AGUI_URL` (Vite development) to
that address.

## Test the workflow with DevUI

```powershell
.\oexcelerate\Scripts\python.exe app_devui.py
```

Open `http://127.0.0.1:8090`. This is useful for agent/workflow debugging, but
the DevUI is provided by Agent Framework and does not render the custom
drag-and-drop uploader.

## Configuration notes

- The BFF requires `AZURE_STORAGE_ACCOUNT_URL` and
  `AZURE_STORAGE_CONTAINER_NAME` for uploads.
- Use `AZURE_STORAGE_ALLOWED_CONTAINERS` to restrict user-selectable containers.
- The BFF limits each upload request to 10 files and 25 MB.
- With managed identity, grant the BFF identity **Storage Blob Data Contributor**
  for uploads. The workflow identity needs read access to the same container.
- When deployed to Azure App Service, use `npm start` as the startup command
  and configure `UPSTREAM_AGUI_URL`, storage settings, and any Entra settings
  as App Service application settings. Do not use the local `.env` loader in
  production.

## Build verification

```powershell
cd ui
npm.cmd run build
```
