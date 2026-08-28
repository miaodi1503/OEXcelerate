from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path

from agent_framework import SupportsAgentRun
from agent_framework.foundry import (
    FoundryChatClient,
    FoundryMemoryProvider,
)

from utils.user_scope import memory_enabled, resolve_user_scope

PROMPTS_DIR = Path(__file__).resolve().parent.parent / "prompts"
logger = logging.getLogger(__name__)


class ScopedFoundryMemoryProvider(FoundryMemoryProvider):
    """``FoundryMemoryProvider`` that resolves ``scope`` per request.

    The base provider fixes ``scope`` at construction, but one workflow instance
    serves every caller, so the memory namespace is resolved per request. The
    constructor value is used only as a fallback (e.g. local development).
    """

    @property
    def scope(self) -> str:  # type: ignore[override]
        return resolve_user_scope(self._fallback_scope)

    @scope.setter
    def scope(self, value: str) -> None:
        # Absorbs the base ``__init__``'s ``self.scope = scope`` assignment; the
        # constructed value becomes the per-request fallback.
        self._fallback_scope = value


@lru_cache
def load_prompt_text(prompt_name: str) -> str:
    """Load prompt markdown content from config/prompt directory"""
    filename = f"{prompt_name}_prompt.md"
    path = PROMPTS_DIR / filename
    if not path.exists():
        raise FileNotFoundError(f"Prompts file not found: {filename}")
    return path.read_text(encoding="utf-8")


class AgentFactory:
    def __init__(self, client: FoundryChatClient, memory_store_name: str) -> None:
        self._client = client
        self._default_model = client.model
        self._memory_store_name = memory_store_name
        # Sibling clients keyed by model deployment name. Each agent can run on a
        # different deployment so the workflow doesn't hammer a single model's TPM
        # quota; deployments of *different* models also draw from separate quota
        # pools, which is the only way splitting actually raises throughput.
        self._clients: dict[str, FoundryChatClient] = {}

    def _client_for(self, model: str | None) -> FoundryChatClient:
        """Return the client bound to ``model``, reusing the default when unset.

        Sibling clients share the default client's ``AIProjectClient`` (and thus
        its endpoint + credential), so creating one per model is cheap.
        """
        if not model or model == self._default_model:
            return self._client
        client = self._clients.get(model)
        if client is None:
            client = FoundryChatClient(
                project_client=self._client.project_client,
                model=model,
            )
            self._clients[model] = client
        return client

    @property
    def project_client(self):
        """Azure AI Project client used for direct memory-store calls."""
        return self._client.project_client

    @property
    def chat_client(self) -> FoundryChatClient:
        """Default chat client bound to the primary model deployment."""
        return self._client

    @property
    def memory_store_name(self) -> str:
        return self._memory_store_name

    def create_agent(
        self,
        *,
        name: str,
        prompt_name: str,
        tools: list | None = None,
        scope: str | None = None,
        with_memory: bool = False,
        model: str | None = None,
    ) -> SupportsAgentRun:
        instructions = load_prompt_text(prompt_name)
        client = self._client_for(model)

        providers: list = []
        if with_memory and memory_enabled():  # added memory flag check
            if not scope:
                raise ValueError(
                    f"Agent '{name}' requested memory but no user scope was provided"
                )
            providers.append(
                ScopedFoundryMemoryProvider(
                    project_client=self._client.project_client,
                    memory_store_name=self._memory_store_name,
                    scope=scope,  # fallback; per-request scope wins (see utils.user_scope)
                )
            )

        return client.as_agent(
            name=name,
            instructions=instructions,
            tools=tools or [],
            context_providers=providers,
        )
