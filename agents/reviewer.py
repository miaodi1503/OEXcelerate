from agents.base import AgentFactory


def build_reviewer_agent(factory: AgentFactory):
    return factory.create_agent(
        name="reviewer",
        prompt_name="reviewer",
    )


__all__ = ["build_reviewer_agent"]
