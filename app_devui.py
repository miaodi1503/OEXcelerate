import logging
import os

from agent_framework.foundry import FoundryChatClient
from azure.identity.aio import DefaultAzureCredential
from dotenv import load_dotenv

from agents import AgentFactory
from agents.workflow import build_oexcelerate_workflow
from conversation.compaction import build_compaction_providers

load_dotenv(override=False)

os.environ.setdefault("WORKFLOW_PROGRESS_MARKERS", "false")

USER_SCOPE = os.environ.get("MEMORY_USER_SCOPE", "user-td001")

credential = DefaultAzureCredential()

client = FoundryChatClient(
    project_endpoint=os.environ["AZURE_FOUNDRY_PROJECT_ENDPOINT"],
    model=os.environ["AZURE_OPENAI_DEPLOYMENT"],
    credential=credential,
    allow_preview=True,
)


def main() -> None:
    from agent_framework.devui import register_cleanup, serve

    logging.basicConfig(level=logging.INFO, format="%(message)s")

    factory = AgentFactory(client, os.environ.get("MEMORY_STORE_NAME", ""))
    workflow = build_oexcelerate_workflow(factory, user_scope=USER_SCOPE)

    history, compaction = build_compaction_providers(client)
    agent = workflow.as_agent(
        name="oexcelerateWorkflow",
        context_providers=[history, compaction],
    )

    register_cleanup(agent, credential.close)

    logging.getLogger(__name__).info(
        "Starting oexcelerateWorkflow in DevUI at http://127.0.0.1:8090"
    )
    serve(entities=[agent], auto_open=False, instrumentation_enabled=True)


if __name__ == "__main__":
    main()
