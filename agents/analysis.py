from agents.base import AgentFactory


def build_analysis_agent(factory: AgentFactory):
    return factory.create_agent(
        name="analysis",
        prompt_name="analysis",
    )


__all__ = ["build_analysis_agent"]
