"""Per-request user memory scope.

The Foundry hosting platform injects a per-user partition key
(``x-agent-user-isolation-key``) on every protocol request, surfaced as
``ResponseContext.isolation.user_key``. That key is unique per caller identity
(the signed-in Entra user), so it is the correct namespace for user-private
memory.

A single hosted workflow instance serves every caller, so the memory scope
cannot be fixed at build time. The hosted server (``app_hosted.py``) reads the
platform key per request and publishes it here through a ``ContextVar`` (which is
per-asyncio-task, so concurrent requests never see each other's scope). The
memory provider and the judge's memory-write read it back so each request's
memory is scoped to its caller.

Locally (DevUI, or ``app_hosted`` run without the platform) the header is absent,
so callers fall back to the static ``MEMORY_USER_SCOPE`` / ``DEFAULT_USER_SCOPE``.
"""

from __future__ import annotations

import contextvars
import os

DEFAULT_USER_SCOPE = "user-td001"

# Per-asyncio-task holder for the current request's memory scope. ``None`` means
# no per-request scope was set (e.g. local development); callers fall back to a
# static default.
current_user_scope: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_user_scope", default=None
)


def resolve_user_scope(fallback: str | None = None) -> str:
    """Return the active memory scope for the current request.

    Prefers the per-request platform key, then an explicit ``fallback`` (the
    scope a caller was constructed with), then the ``MEMORY_USER_SCOPE``
    environment variable, then ``DEFAULT_USER_SCOPE``.
    """
    return (
        current_user_scope.get()
        or fallback
        or os.environ.get("MEMORY_USER_SCOPE")
        or DEFAULT_USER_SCOPE
    )


def memory_enabled() -> bool:
    """Return whether Foundry memory is explicitly enabled.

    ``MEMORY_ENABLE`` is retained for compatibility with existing local .env
    files; hosted deployments should use ``MEMORY_ENABLED``. Memory defaults to
    off because this application has no memory store configured.
    """
    value = os.environ.get("MEMORY_ENABLED", os.environ.get("MEMORY_ENABLE", "false"))
    return value.strip().lower() not in (
        "0",
        "false",
        "no",
    )


__all__ = [
    "DEFAULT_USER_SCOPE",
    "current_user_scope",
    "memory_enabled",
    "resolve_user_scope",
]
