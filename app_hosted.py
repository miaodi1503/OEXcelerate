"""Foundry hosted-agent server: Responses protocol (the workflow "brain").

The Foundry platform runs this container on **platform-managed Container App
infrastructure** (``host: azure.ai.agent`` in ``azure.yaml`` + ``agent.yaml``).
It exposes the ``oexcelerateWorkflow`` agent over the standard OpenAI **Responses**
protocol (``POST /responses`` ...), which Foundry uses for model output and tool
calls. This is the *only* place the multi-agent workflow runs.

The browser does not talk to this server directly. A separate, stateless AG-UI
translator container (``app_agui.py``) speaks the AG-UI protocol to the frontend
and forwards each run to this Responses endpoint through Azure API Management:

    Browser (AG-UI) -> app_agui.py -> APIM -> app_hosted.py (Responses) -> models

Run locally (mirrors the hosted container, serves ``POST /responses`` on 8088):

    python app_hosted.py
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import AsyncIterable
from typing import Any

from agent_framework.foundry import FoundryChatClient
from agent_framework_foundry_hosting import ResponsesHostServer
from azure.ai.agentserver.responses import ResponseContext
from azure.ai.agentserver.responses.models import CreateResponse, ResponseStreamEvent
from azure.identity.aio import DefaultAzureCredential
from dotenv import load_dotenv

from agents import AgentFactory
from agents.workflow import build_oexcelerate_workflow
from utils.user_scope import DEFAULT_USER_SCOPE, current_user_scope

load_dotenv(override=False)

logger = logging.getLogger(__name__)

USER_SCOPE = os.environ.get("MEMORY_USER_SCOPE", DEFAULT_USER_SCOPE)

# Platform-injected header carrying the per-user isolation key. Read it directly
# rather than via ``context.isolation`` so the code survives agent-server SDK
# version drift: older builds exposed an ``IsolationContext`` at
# ``context.isolation.user_key`` while newer builds dropped that attribute but
# still send the header (surfaced on ``context.client_headers``).
_USER_ISOLATION_HEADER = "x-agent-user-isolation-key"


def _resolve_user_key(context: ResponseContext) -> str:
    """Best-effort per-request user isolation key, robust across SDK versions.

    Prefers the ``context.isolation.user_key`` convenience field when present,
    then the raw platform header, and finally falls back to an empty string
    (callers then use the static ``USER_SCOPE``). Never raises on a missing
    attribute, so an SDK change cannot crash the response handler.
    """
    isolation = getattr(context, "isolation", None)
    if isolation is not None:
        key = getattr(isolation, "user_key", None)
        if key:
            return key.strip()
    headers = getattr(context, "client_headers", None) or {}
    return (headers.get(_USER_ISOLATION_HEADER) or "").strip()


credential = DefaultAzureCredential()

# Foundry injects FOUNDRY_PROJECT_ENDPOINT for hosted runs. The local .env uses
# the older AZURE_FOUNDRY_PROJECT_ENDPOINT name, so support both.
PROJECT_ENDPOINT = (
    os.environ.get("FOUNDRY_PROJECT_ENDPOINT")
    or os.environ["AZURE_FOUNDRY_PROJECT_ENDPOINT"]
)

# Foundry injects AZURE_AI_MODEL_DEPLOYMENT_NAME in hosted runs. Retain the
# local .env deployment names as fallbacks.
MODEL_DEPLOYMENT_NAME = (
    os.environ.get("AZURE_AI_MODEL_DEPLOYMENT_NAME")
    or os.environ.get("AZURE_MODEL_DEPLOYMENT_NAME")
    or os.environ["AZURE_OPENAI_DEPLOYMENT"]
)

client = FoundryChatClient(
    project_endpoint=PROJECT_ENDPOINT,
    model=MODEL_DEPLOYMENT_NAME,
    credential=credential,
    allow_preview=True,
)


def build_agent() -> Any:
    """Assemble the oexcelerate workflow and host it as a single agent.

    No in-memory history/compaction providers are attached here: the workflow
    relies on Foundry's native threading, so the AG-UI translator sends the full
    message history on every run and the workflow ingress inlines the prior turns
    verbatim. Attaching in-memory providers would be lost between requests (the
    container may deactivate) and ``ResponsesHostServer`` rejects a history
    provider with ``load_messages``.

    Cross-turn continuity is owned by the Foundry platform's native message
    threading, not by this container: each request carries the full conversation,
    so no durable session store is needed.
    """
    factory = AgentFactory(client, os.environ.get("MEMORY_STORE_NAME", ""))
    workflow = build_oexcelerate_workflow(factory, user_scope=USER_SCOPE)
    return workflow.as_agent(name="oexcelerateWorkflow")


class ScopedResponsesHostServer(ResponsesHostServer):
    """Hosts the workflow with per-request memory scoping.

    The Foundry platform injects ``x-agent-user-isolation-key`` (unique per
    caller identity) on every protocol request, surfaced as
    ``context.isolation.user_key``. A single workflow instance serves all
    callers, so the memory scope is resolved per request from that key and
    published through a ``ContextVar`` that the memory provider and judge read
    back, keeping each request's memory caller-private.

    The scope is set on the async iterable that drives the agent run (not just in
    this coroutine) so it stays active in the same execution context that iterates
    it, even under streaming. Absent the platform header (local dev) callers fall
    back to the static default scope. Cross-turn conversation continuity is
    handled by Foundry's native message threading (the full thread arrives on each
    request), so this server keeps no durable session state.
    """

    async def _handle_response(
        self,
        request: CreateResponse,
        context: ResponseContext,
        cancellation_signal: asyncio.Event,
    ) -> AsyncIterable[ResponseStreamEvent | dict[str, Any]]:
        user_key = _resolve_user_key(context)
        scope = user_key or USER_SCOPE

        inner = await super()._handle_response(request, context, cancellation_signal)

        async def _scoped() -> AsyncIterable[ResponseStreamEvent | dict[str, Any]]:
            scope_token = current_user_scope.set(scope)
            try:
                async for event in inner:
                    yield event
            finally:
                current_user_scope.reset(scope_token)

        return _scoped()


_agent = build_agent()
app = ScopedResponsesHostServer(_agent)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ["PORT"]) if os.environ.get("PORT") else None
    logger.info("Starting oexcelerateWorkflow hosted server (Responses protocol)")
    app.run(host=host, port=port)


if __name__ == "__main__":
    main()
