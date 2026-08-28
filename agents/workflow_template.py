from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from agent_framework import (
    AgentResponseUpdate,
    Case,
    Content,
    Default,
    Executor,
    Message,
    SupportsAgentRun,
    WorkflowBuilder,
    WorkflowContext,
    handler,
)
from azure.identity.aio import DefaultAzureCredential
from azure.search.documents.knowledgebases.aio import KnowledgeBaseRetrievalClient
from azure.search.documents.knowledgebases.models import (
    KnowledgeBaseMessage,
    KnowledgeBaseMessageTextContent,
    KnowledgeBaseRetrievalRequest,
)
from typing_extensions import Never

from agents import (
    AgentFactory,
    build_analysis_agent,
    build_judge_agent,
    build_medical_knowledge_agent,
    build_router_agent,
    build_writer_agent,
)
from storage.models import ResearchLedger
from utils.evidence import (
    build_evidence_digest,
    bundle_from_dicts,
    kb_references_to_citations,
    kb_response_text,
    parse_medknow_items,
)
from utils.parsing import (
    analysis_from_text,
    extract_structured_issues,
    judge_from_text,
    parse_router_decision,
)
from utils.user_scope import (
    memory_enabled,
    resolve_user_scope,
)
from utils.validation import (
    format_citation_feedback,
    judge_rationale_flags_hallucination,
    validate_citations_against_evidence,
)

logger = logging.getLogger(__name__)

MAX_REVISIONS = 2

# Streaming replay of the approved final answer.
_STREAM_CHUNK_TOKENS = 3
_STREAM_CHUNK_DELAY_SECONDS = float(
    os.environ.get("ANSWER_STREAM_DELAY_SECONDS", "0.02")
)
_TOKEN_SPLIT = re.compile(r"\S+\s*|\s+")


# Progress markers travel on the TEXT stream, not the reasoning stream. The
# workflow is hosted remotely (Responses protocol) and surfaced to the browser
# by the AG-UI translator as a plain chat agent, so per-executor step events
# never cross that boundary. The deployed browser client (@ag-ui/client 0.0.x)
# also rejects the newer REASONING_* AG-UI events, so reasoning content would
# break the whole stream. Instead each progress update is emitted as a normal
# text output wrapped in these sentinels; the frontend extracts the JSON payload
# into the progress panel and strips the sentinel block from the rendered answer.
_PROGRESS_OPEN = "\u27e6STEP\u27e7"
_PROGRESS_CLOSE = "\u27e6/STEP\u27e7"


def _progress_markers_enabled() -> bool:
    """Progress sentinel are a custom UI feature, DevUI renders them raw.
    Remove them once DevUI no longer needed.
    """
    return os.environ.get("WORKFLOW_PROGRESS_MARKERS", "true").strip().lower() not in (
        "0",
        "false",
        "no",
    )


async def _emit_progress(
    ctx: WorkflowContext,
    step: str,
    status: str = "in-progress",
    detail: str | None = None,
) -> None:
    """Stream a workflow progress marker to the client for progress feedback.

    Only emitted while streaming (the progress panel is a live-run affordance).
    The payload is a sentinel-wrapped JSON object the frontend parses; see the
    module-level note on ``_PROGRESS_OPEN`` for why this rides the text channel.
    """
    if not _progress_markers_enabled() or not ctx.is_streaming():
        return
    payload = json.dumps({"step": step, "status": status, "detail": detail})
    await ctx.yield_output(
        AgentResponseUpdate(
            contents=[
                Content.from_text(text=f"{_PROGRESS_OPEN}{payload}{_PROGRESS_CLOSE}")
            ],
            role="assistant",
            message_id="workflow_progress",
        )
    )


async def _emit_final_output(ctx: WorkflowContext, text: str) -> None:
    """Yield the final answer, streaming it as token-like deltas when streaming.

    Non-streaming runs get the whole string in one ``output`` event (unchanged
    behavior). Streaming runs get many small ``AgentResponseUpdate`` deltas that
    share one message id; the hosted Responses server relays each as an
    ``output_text.delta`` -> the AG-UI translator -> the browser, so the reviewed
    answer appears progressively.
    """
    if not text or not ctx.is_streaming():
        await ctx.yield_output(text)
        return

    message_id = uuid.uuid4().hex
    response_id = uuid.uuid4().hex
    tokens = _TOKEN_SPLIT.findall(text)
    for start in range(0, len(tokens), _STREAM_CHUNK_TOKENS):
        chunk = "".join(tokens[start : start + _STREAM_CHUNK_TOKENS])
        if not chunk:
            continue
        await ctx.yield_output(
            AgentResponseUpdate(
                contents=[Content.from_text(text=chunk)],
                role="assistant",
                message_id=message_id,
                response_id=response_id,
            )
        )
        if _STREAM_CHUNK_DELAY_SECONDS > 0:
            await asyncio.sleep(_STREAM_CHUNK_DELAY_SECONDS)


@dataclass
class WorkflowState:
    question: str
    context: str = field(default_factory=dict)
    conversation_history: str = ""
    ledger: ResearchLedger | None = None
    router_decision: dict = field(default_factory=dict)
    kb_grounded: bool = False
    revision_round: int = 0
    revision_notes: str | None = None
    final_response: str = ""

    def agent_input(self) -> str:
        """Latest question enriched with prior conversation turns.

        The workflow is hosted ``as_agent`` and relies on Foundry's native
        threading: the full chat thread arrives at the ingress every turn.
        Downstream agents are stateless per run, so we inline the earlier turns
        here; otherwise a question that refers back to a case shared several turns
        ago ("what's the dose for that patient?") loses its context.
        """
        if not self.conversation_history:
            return self.question
        return (
            "Prior conversation (earlier turns the current question may refer to):\n"
            f"{self.conversation_history}\n\n"
            f"Current question: {self.question}"
        )


class RouterExecutor(Executor):
    def __init__(self, agent: SupportsAgentRun, id: str = "router") -> None:
        super().__init__(id=id)
        self._agent = agent

    @handler
    async def route(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(ctx, "Router", "in-progress", "Evaluating query routing")
        result = await self._agent.run(state.agent_input())
        state.router_decision = parse_router_decision(result.text or "")
        await _emit_progress(ctx, "Router", "completed")
        await ctx.send_message(state)


class KBSearchExecutor(Executor):
    """Foundry IQ knowledge base retrieval (agentic retrieval).

    Queries the knowledge base (provision_knowledgebase.py) via
    ``KnowledgeBaseRetrievalClient``: the KB decomposes the question into
    sub-queries, runs them over the oexcelerate index, reranks, and synthesizes a
    grounded answer with references. Falls back to parametric knowledge when the
    KB is unreachable or returns no grounded references.
    """

    def __init__(
        self,
        *,
        endpoint: str,
        knowledge_base_name: str,
        id: str = "kb_search",
    ) -> None:
        super().__init__(id=id)
        self._endpoint = endpoint
        self._kb_name = knowledge_base_name

    async def _retrieve(self, question: str):
        # Fresh client + credential per call keeps the async lifecycle simple and
        # avoids sharing an aiohttp session across the workflow's executors.
        async with (
            DefaultAzureCredential() as credential,
            KnowledgeBaseRetrievalClient(
                endpoint=self._endpoint,
                credential=credential,
                knowledge_base_name=self._kb_name,
            ) as client,
        ):
            request = KnowledgeBaseRetrievalRequest(
                messages=[
                    KnowledgeBaseMessage(
                        role="user",
                        content=[KnowledgeBaseMessageTextContent(text=question)],
                    )
                ],
                include_activity=False,
            )
            return await client.retrieve(request)

    @handler
    async def search(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx, "Evidence Search", "in-progress", "Searching Foundry IQ knowledge base"
        )
        try:
            response = await self._retrieve(state.agent_input())
        except Exception as e:
            logger.exception(
                "KB retrieval failed, falling back to parametric option: %s", e
            )
            state.kb_grounded = False
            await _emit_progress(
                ctx,
                "Evidence Search",
                "failed",
                "Knowledge base unreachable — using parametric knowledge",
            )
            await ctx.send_message(state)  # -> knowledge_fallback via existing edge
            return

        # Grounding is established only when the KB returns at least one reference.
        answer = kb_response_text(response)
        citations = kb_references_to_citations(response)
        state.kb_grounded = bool(
            citations
        )  # <- drives fallback routing + writer/judge guards

        # Carry the KB's synthesized summary plus one evidence item per reference
        # so the analysis/writer stages can ground and cite against the KB.
        items: list[dict] = [
            {"summary": answer, "source_type": "internal_docs"},
            *citations,
        ]
        bundle = bundle_from_dicts("internal_docs", state.question, items)
        state.ledger.add_bundle(bundle)
        if state.kb_grounded:
            await _emit_progress(
                ctx,
                "Evidence Search",
                "completed",
                f"{len(citations)} grounded reference(s) retrieved",
            )
        else:
            await _emit_progress(
                ctx,
                "Evidence Search",
                "failed",
                "No grounded references — using parametric knowledge",
            )
        await ctx.send_message(state)


class KnowledgeExecutor(Executor):
    """Parametric medical knowledge agent used for both KB and parametric branches."""

    def __init__(self, agent: SupportsAgentRun, id: str = "knowledge") -> None:
        super().__init__(id=id)
        self._agent = agent

    @handler
    async def retrieve(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx,
            "Medical Knowledge",
            "in-progress",
            "Retrieving parametric medical knowledge",
        )
        result = await self._agent.run(state.agent_input())
        items = parse_medknow_items(result.text or "")
        bundle = bundle_from_dicts("medical_knowledge", state.question, items)
        state.ledger.add_bundle(bundle)
        await _emit_progress(ctx, "Medical Knowledge", "completed")
        await ctx.send_message(state)


# class EvidenceJoinExecutor(Executor):
#     """Fan-in target: receives a list[WorkflowState] from KB + knowledge branches."""

#     def __init__(self, id: str = "evidence_join") -> None:
#         super().__init__(id=id)

#     @handler
#     async def join(
#         self, states: list[WorkflowState], ctx: WorkflowContext[WorkflowState]
#     ) -> None:
#         merged = states[0]  # both branches mutate same ledger object so need to merge
#         await ctx.send_message(merged)


class AnalysisExecutor(Executor):
    def __init__(self, agent: SupportsAgentRun, id: str = "analysis") -> None:
        super().__init__(id=id)
        self._agent = agent

    @handler
    async def analyze(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx, "Evidence Analysis", "in-progress", "Analyzing evidence"
        )
        digest = build_evidence_digest(state.ledger, max_chars=15000)
        prompt = f"Question: {state.agent_input()}\n\nEvidence:\n{digest}"
        result = await self._agent.run(prompt)
        state.ledger.record_analysis(analysis_from_text(result.text or ""))
        await _emit_progress(ctx, "Evidence Analysis", "completed")
        await ctx.send_message(state)


class WriterExecutor(Executor):
    def __init__(self, agent: SupportsAgentRun, id: str = "writer") -> None:
        super().__init__(id=id)
        self._agent = agent

    @handler
    async def write(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        is_revision = bool(state.revision_notes)
        await _emit_progress(
            ctx,
            "Report Writing",
            "revision" if is_revision else "in-progress",
            (
                f"Revising draft (round {state.revision_round})"
                if is_revision
                else "Drafting response"
            ),
        )
        digest = build_evidence_digest(state.ledger, max_chars=8000)
        analysis = state.ledger.analysis.as_dict() if state.ledger.analysis else {}
        prompt = (
            f"Question: {state.agent_input()}\n\nAnalysis: {analysis}\n\n"
            f"Evidence:\n{digest}\n"
        )
        if state.revision_notes:
            prompt += f"\n---REVISION FEEDBACK ---\n{state.revision_notes}\n"

        # Only enforce citation validation when we have grounded KB evidence.
        # On a parametric fallback (KB miss) there are legitimately no citations,
        # so validating would reject a correct, properly-disclosed answer.

        draft = ""
        for _ in range(2):  # citation self-revision retries
            result = await self._agent.run(prompt)
            draft = result.text or ""
            if not state.kb_grounded:
                break  # parametric fallback: skip citation enforcement
            validation = validate_citations_against_evidence(
                draft, state.ledger.evidence_bundles
            )
            if validation["valid"]:
                break
            prompt += "\n" + format_citation_feedback(validation)

        state.ledger.record_draft(draft)
        await _emit_progress(ctx, "Report Writing", "completed")
        await ctx.send_message(state)


class JudgeExecutor(Executor):
    """Emits revision feedback back to Writer OR yields the final output"""

    def __init__(
        self,
        agent: SupportsAgentRun,
        *,
        project_client,
        memory_store_name: str,
        user_scope: str,
        id: str = "judge",
    ) -> None:
        super().__init__(id=id)
        self._agent = agent
        self._project_client = project_client
        self._memory_store_name = memory_store_name
        self._user_scope = user_scope

    @handler
    async def review(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx,
            "Quality Assurance",
            "in-progress",
            "Reviewing draft for critical issues",
        )
        result = await self._agent.run(
            f"Question: {state.question}\n\nDraft:\n{state.ledger.draft_response}"
        )
        verdict = judge_from_text(result.text or "")
        state.ledger.record_verdict(verdict)

        # The hallucination veto targets fabricated citations. On a parametric
        # fallback (KB miss) there are no citations to fabricate, so only enforce
        # it when we have grounded KB evidence.

        hallucinated = state.kb_grounded and judge_rationale_flags_hallucination(
            verdict
        )
        passed = verdict.verdict.lower() == "pass" and not hallucinated

        if passed or state.revision_round >= MAX_REVISIONS:
            await _emit_progress(
                ctx,
                "Quality Assurance",
                "completed",
                "Approved" if passed else "Revision limit reached",
            )
            state.final_response = state.ledger.draft_response or ""
            await self._persist_memory(state)  # write QA pair to memory
            await _emit_final_output(ctx, state.final_response)
        else:
            await _emit_progress(
                ctx, "Quality Assurance", "revision", "Sending draft back for revision"
            )
            state.revision_round += 1
            state.revision_notes = extract_structured_issues(result.text or "")
            await ctx.send_message(state)  # route back to Writer by conditional edge

    async def _persist_memory(self, state: WorkflowState) -> None:
        if not memory_enabled() or not state.final_response.strip():
            return
        items = [
            {"role": "user", "type": "message", "content": state.question},
            {"role": "assistant", "type": "message", "content": state.final_response},
        ]
        try:
            await self._project_client.beta.memory_stores.begin_update_memories(
                name=self._memory_store_name,
                scope=resolve_user_scope(self._user_scope),
                items=items,
                update_delay=0,
            )
        except Exception as e:
            logger.warning(f"Failed to persist final answer to memory: {e}")


class OutputExecutor(Executor):
    """Cache / shortcut branch: returns the routers direct memory response"""

    def __init__(self, id: str = "output") -> None:
        super().__init__(id=id)

    @handler
    async def cache_respond(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[Never, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx, "Memory Response", "in-progress", "Answering directly from memory"
        )
        decision = state.router_decision
        await _emit_progress(ctx, "Memory Response", "completed")
        await _emit_final_output(
            ctx, decision.get("response") or decision.get("cache_response") or ""
        )


class InputExecutor(Executor):
    """Ingress adapter: turns inbound chat messages into the seed WorkflowState.

    Hosting the workflow as an agent (``workflow.as_agent()``) requires the start
    executor to accept ``list[Message]``. This executor extracts the clinician
    question from the latest user turn and initialises the ResearchLedger that the
    downstream executors mutate.

    Conversation continuity uses Foundry's native threading: the full chat thread
    arrives here every turn, so the earlier turns are inlined verbatim into the
    stateless sub-agent calls (see ``WorkflowState.agent_input``).
    """

    def __init__(self, id: str = "input") -> None:
        super().__init__(id=id)

    @handler
    async def ingest(
        self, messages: list[Message], ctx: WorkflowContext[WorkflowState]
    ) -> None:
        question = ""
        last_user_idx = -1
        for idx in range(len(messages) - 1, -1, -1):
            text = (messages[idx].text or "").strip()
            if messages[idx].role == "user" and text:
                question = text
                last_user_idx = idx
                break
        if not question:
            question = "\n".join(
                (message.text or "").strip() for message in messages if message.text
            ).strip()

        # Preserve every earlier turn so the question can reference a case shared
        # several turns ago. The latest user turn becomes ``question``; all other
        # turns become the conversation history fed to downstream agents. Foundry's
        # native threading delivers the full thread each turn, so it is inlined
        # verbatim here.
        prior_turns: list[tuple[str, str]] = []
        for idx, message in enumerate(messages):
            if idx == last_user_idx:
                continue
            text = (message.text or "").strip()
            if not text:
                continue
            role = "user" if message.role == "user" else "assistant"
            prior_turns.append((role, text))

        conversation_history = "\n".join(
            f"{role}: {text}" for role, text in prior_turns
        )

        state = WorkflowState(
            question=question,
            conversation_history=conversation_history,
            ledger=ResearchLedger(
                question=question,
                created_at=datetime.now(timezone.utc),
                analysis=None,
                draft_response=None,
                judge_verdict=None,
                context={},
            ),
        )
        await ctx.send_message(state)


def build_oexcelerate_workflow(factory: AgentFactory, *, user_scope: str):
    router = RouterExecutor(
        build_router_agent(
            factory,
            user_scope=user_scope,
        )
    )
    kb_search = KBSearchExecutor(
        endpoint=os.environ["AZURE_SEARCH_SERVICE_ENDPOINT"],
        knowledge_base_name=os.environ.get(
            "KNOWLEDGE_BASE_NAME", "oexcelerate-knowledge-base"
        ),
    )
    knowledge_fallback = KnowledgeExecutor(
        build_medical_knowledge_agent(factory),
        id="knowledge_fallback",
    )
    # knowledge_param = KnowledgeExecutor(
    #     build_medical_knowledge_agent(factory),
    #     id="knowledge",
    # )
    # join = EvidenceJoinExecutor()
    analysis = AnalysisExecutor(build_analysis_agent(factory))
    writer = WriterExecutor(build_writer_agent(factory))
    judge = JudgeExecutor(
        build_judge_agent(factory),
        project_client=factory.project_client,
        memory_store_name=factory.memory_store_name,
        user_scope=user_scope,
    )
    output = OutputExecutor()
    ingress = InputExecutor()

    # def action_is(name: str):
    #     return lambda s: (s.router_decision.get("action") or "")

    return (
        WorkflowBuilder(start_executor=ingress, max_iterations=20)
        .add_edge(ingress, router)
        .add_switch_case_edge_group(
            router,
            [
                # Case(condition=action_is("cache_respond"), target=output),
                # Case(condition=action_is("kb_search"), target=kb_search),
                # Default(target=knowledge_param),  # parametric
                Case(
                    condition=lambda s: (s.router_decision.get("action") or "")
                    == "respond",
                    target=output,
                ),
                Default(target=kb_search),  # all research through Foundry IQ
            ],
        )
        # kb branch: fan out to KB tool and Knowledge agent then fan in
        # .add_fan_out_edges(kb_search, [knowledge_kb])
        # .add_fan_in_edges([kb_search, knowledge_kb], join)
        # .add_edge(join, analysis)
        # # parametric branch
        # .add_edge(knowledge_param, analysis)
        .add_edge(kb_search, analysis, condition=lambda s: s.kb_grounded)
        .add_edge(kb_search, knowledge_fallback, condition=lambda s: not s.kb_grounded)
        .add_edge(knowledge_fallback, analysis)
        .add_edge(analysis, writer)
        .add_edge(writer, judge)
        .add_edge(
            judge, writer, condition=lambda s: not s.final_response
        )  # loop back until pass or max_revisions
        .build()
    )
