import os

from agents.base import AgentFactory


def build_router_agent(factory: AgentFactory, *, user_scope: str):
    return factory.create_agent(
        name="router",
        prompt_name="router",
        scope=user_scope,  # per-user memory partiition
        with_memory=True,
        model=os.environ.get("ROUTER_MODEL_DEPLOYMENT_NAME"),
    )


__all__ = ["build_router_agent"]
