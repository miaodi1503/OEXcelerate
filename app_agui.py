"""AG-UI protocol translator (edge container).

Thin, **stateless** FastAPI edge that speaks the AG-UI protocol (streaming SSE)
to the browser and forwards every run to the Foundry hosted agent's **Responses**
endpoint through Azure API Management (APIM). Embeds no workflow logic — the
hosted agent (``app_hosted.py``) is the only place the multi-agent workflow runs.
Conversation continuity is owned by Foundry's native message threading, so this
translator keeps no in-process history. Auth is managed identity end-to-end (no
API keys). Serves AG-UI at ``/oexcelerate`` and a health probe at ``/health``.

See the "Web frontend (AG-UI protocol)" section of the README for the full
architecture, request path, end-to-end auth chain, environment variables, and
local-run instructions.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Sequence
from typing import Any

import uvicorn
from agent_framework import Message
from agent_framework_ag_ui import (
    AgentFrameworkAgent,
    add_agent_framework_fastapi_endpoint,
)
from agent_framework_openai import OpenAIChatClient
from azure.identity.aio import DefaultAzureCredential, get_bearer_token_provider
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from openai import AsyncOpenAI

# The postprovision hook writes a UTF-16 LE .env on Windows, which python-dotenv
# cannot parse. App settings already provide all required values, so tolerate a
# malformed local .env without crashing.
_dotenv_path = os.environ.get("DOTENV_PATH", ".env")
try:
    load_dotenv(_dotenv_path, override=False, encoding="utf-8")
except Exception as _dotenv_err:  # pragma: no cover
    logging.warning("Could not load .env file %s: %s", _dotenv_path, _dotenv_err)

logger = logging.getLogger(__name__)


class _AgentServerCompatChatClient(OpenAIChatClient):
    """Responses client that backfills fields the Azure agentserver schema requires."""

    def _prepare_messages_for_openai(
        self,
        chat_messages: Sequence[Message],
        *,
        request_uses_service_side_storage: bool = True,
    ) -> list[dict[str, Any]]:
        items = super()._prepare_messages_for_openai(
            chat_messages,
            request_uses_service_side_storage=request_uses_service_side_storage,
        )
        for item in items:
            content = item.get("content")
            if not isinstance(content, list):
                continue
            for part in content:
                if isinstance(part, dict) and part.get("type") == "output_text":
                    part.setdefault("annotations", [])
                    part.setdefault("logprobs", [])
        return items


AGUI_PATH = os.environ.get("AGUI_PATH", "/oexcelerate")

# Upstream = APIM's Agent-Responses API, which proxies to the Foundry hosted
# agent's ``POST /responses``. The OpenAI Responses client appends ``/responses``
# to this base URL, so give it the API root (no trailing ``/responses``).
UPSTREAM_BASE_URL = os.environ["AGUI_UPSTREAM_BASE_URL"]
# Model / agent id that APIM routes to (the hosted agent's name/deployment).
UPSTREAM_MODEL = os.environ.get("AGUI_UPSTREAM_MODEL", "oexcelerateWorkflow")
# Azure Responses endpoints require an api-version query parameter. Override
# this value when the APIM/Foundry deployment uses a specific supported version.
UPSTREAM_API_VERSION = os.environ.get("AGUI_UPSTREAM_API_VERSION", "v1")

# Managed-identity auth to the gateway. The Entra scope identifies the audience
# APIM's ``validate-jwt`` policy expects (the gateway app registration, or the
# hosted-agent audience for a passthrough gateway). No keys are stored anywhere:
# the token provider is an async callable the OpenAI SDK invokes -- and caches/
# refreshes -- on every request.
UPSTREAM_SCOPE = os.environ.get("AGUI_UPSTREAM_SCOPE", "https://ai.azure.com/.default")
_credential = DefaultAzureCredential()
_token_provider = get_bearer_token_provider(_credential, UPSTREAM_SCOPE)

# Comma-separated list of allowed browser origins for the frontend. Defaults to
# common local dev ports; override with ALLOWED_ORIGINS in production.
_ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get(
        "ALLOWED_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000",
    ).split(",")
    if origin.strip()
]


def build_agent():
    """Wrap the remote hosted agent (via APIM) as a local AG-UI-capable agent.


    The chat client targets the hosted agent's Responses endpoint through APIM;
    this process holds no workflow logic or model credentials. Foundry threads
    the full conversation into each run, so no client-side history management is
    needed here. Auth is a managed-identity bearer token, refreshed per request
    by the OpenAI SDK.
    """
    # Use an explicitly configured OpenAI-compatible client for the APIM
    # Responses route. This prevents unrelated AZURE_OPENAI_ENDPOINT settings
    # in .env from conflicting with AGUI_UPSTREAM_BASE_URL, while still sending
    # Azure's required api-version query parameter.
    upstream_client = AsyncOpenAI(
        base_url=UPSTREAM_BASE_URL,
        api_key=_token_provider,
        default_query={"api-version": UPSTREAM_API_VERSION},
    )
    client = _AgentServerCompatChatClient(
        model=UPSTREAM_MODEL,
        async_client=upstream_client,
    )
    return client.as_agent(name="oexcelerateWorkflow")


app = FastAPI(title="oexcelerate Workflow AG-UI Translator")


# CORS must be installed here: the AG-UI endpoint's ``allow_origins`` argument is
# a no-op in the current agent_framework_ag_ui release (its handler never wires
# CORS), so the browser's preflight OPTIONS gets a 405 with no
# Access-Control-Allow-Origin header and the fetch is blocked. Adding Starlette's
# CORSMiddleware answers the preflight and stamps the response headers.
app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_runner = AgentFrameworkAgent(agent=build_agent())
add_agent_framework_fastapi_endpoint(
    app,
    agent=_runner,
    path=AGUI_PATH,
    allow_origins=_ALLOWED_ORIGINS,
)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.on_event("shutdown")
async def _close_resources() -> None:
    await _credential.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8090"))
    logger.info(
        "Starting oexcelerateWorkflow AG-UI translator on http://%s:%s%s -> %s",
        host,
        port,
        AGUI_PATH,
        UPSTREAM_BASE_URL,
    )
    uvicorn.run(app, host=host, port=port, log_config=None)


if __name__ == "__main__":
    main()
