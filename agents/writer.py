from agents.base import AgentFactory


def build_writer_agent(factory: AgentFactory):
    return factory.create_agent(
        name="writer",
        prompt_name="writer",
    )


__all__ = ["build_writer_agent"]
