from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from io import BytesIO
from dotenv import load_dotenv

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
from azure.storage.blob.aio import BlobServiceClient
from typing_extensions import Never

try:
    from docx import Document as DocxDocument
except Exception:  # pragma: no cover - optional extraction dependency
    DocxDocument = None  # type: ignore[misc,assignment]

try:
    from pypdf import PdfReader
except Exception:  # pragma: no cover - optional extraction dependency
    PdfReader = None  # type: ignore[misc,assignment]

from agents import (
    AgentFactory,
    build_analysis_agent,
    build_reviewer_agent,
    build_writer_agent,
)

logger = logging.getLogger(__name__)

load_dotenv(dotenv_path=".env")

MAX_INFO_ROUNDS = 5
MAX_REWRITES = 2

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


# State markers persist phase and round counts across turns by embedding a JSON
# blob in each assistant message; InputExecutor reads the last one each turn.
_STATE_OPEN = "\u27e6STATE\u27e7"
_STATE_CLOSE = "\u27e6/STATE\u27e7"
_STATE_RE = re.compile(
    re.escape(_STATE_OPEN) + r"(.*?)" + re.escape(_STATE_CLOSE), re.DOTALL
)
_PROGRESS_RE = re.compile(
    re.escape(_PROGRESS_OPEN) + r".*?" + re.escape(_PROGRESS_CLOSE), re.DOTALL
)
_REFERENCE_CONTAINER_OPEN = "\u27e6REFERENCE_CONTAINER\u27e7"
_REFERENCE_CONTAINER_CLOSE = "\u27e6/REFERENCE_CONTAINER\u27e7"
_REFERENCE_CONTAINER_RE = re.compile(
    re.escape(_REFERENCE_CONTAINER_OPEN)
    + r"(.*?)"
    + re.escape(_REFERENCE_CONTAINER_CLOSE),
    re.DOTALL,
)
_CONTAINER_NAME_RE = re.compile(r"^(?!.*--)[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$")


def _embed_state(data: dict) -> str:
    return f"{_STATE_OPEN}{json.dumps(data)}{_STATE_CLOSE}"


def _extract_persisted_state(messages: list[Message]) -> dict | None:
    """Scan messages newest-first for the last embedded STATE marker."""
    for msg in reversed(messages):
        if msg.role != "assistant":
            continue
        m = _STATE_RE.search(msg.text or "")
        if m:
            try:
                return json.loads(m.group(1))
            except (json.JSONDecodeError, KeyError):
                continue
    return None


def _strip_markers(text: str) -> str:
    text = _STATE_RE.sub("", text)
    text = _PROGRESS_RE.sub("", text)
    text = _REFERENCE_CONTAINER_RE.sub("", text)
    return text.strip()


def _selected_reference_container(messages: list[Message], fallback: str) -> str:
    """Return the most recent valid UI-selected Azure container name."""
    allowed = {
        name.strip().lower()
        for name in os.environ.get("AZURE_STORAGE_ALLOWED_CONTAINERS", "").split(",")
        if name.strip()
    }
    for message in reversed(messages):
        if message.role != "user":
            continue
        match = _REFERENCE_CONTAINER_RE.search(message.text or "")
        if not match:
            continue
        container = match.group(1).strip().lower()
        if _CONTAINER_NAME_RE.fullmatch(container) and (
            not allowed or container in allowed
        ):
            return container
        logger.warning("Ignoring invalid or unauthorized requested reference container")
    return fallback


# ---------------------------------------------------------------------------
# Response parsers
# ---------------------------------------------------------------------------


def _parse_analysis_response(text: str) -> tuple[bool, str, str]:
    """Return (sufficient, gaps, questions) from the Analysis agent's response.

    Expects a JSON block, e.g.:
      {"sufficient": true, "gaps": "...", "questions": "..."}
    Falls back to keyword heuristics when no JSON block is present.
    """
    m = re.search(r"```json\s*(\{.*?\})\s*```", text, re.DOTALL)
    if not m:
        m = re.search(r'\{[^{}]*"sufficient"[^{}]*\}', text, re.DOTALL)
    if m:
        raw = m.group(1) if m.lastindex and "```" in m.group(0) else m.group(0)
        try:
            data = json.loads(raw)
            return (
                bool(data.get("sufficient", False)),
                str(data.get("gaps", "")),
                str(data.get("questions", "")),
            )
        except (json.JSONDecodeError, AttributeError):
            pass
    lower = text.lower()
    sufficient = "sufficient" in lower and "insufficient" not in lower
    return sufficient, "", text


def _parse_review_response(text: str) -> tuple[bool, str]:
    """Return (passed, feedback) from the Reviewer agent's response.

    Expects a JSON block, e.g.:
      {"passed": true, "feedback": "..."}
    Falls back to keyword heuristics.
    """
    m = re.search(r"```json\s*(\{.*?\})\s*```", text, re.DOTALL)
    if not m:
        m = re.search(r'\{[^{}]*"passed"[^{}]*\}', text, re.DOTALL)
    if m:
        raw = m.group(1) if m.lastindex and "```" in m.group(0) else m.group(0)
        try:
            data = json.loads(raw)
            return bool(data.get("passed", False)), str(data.get("feedback", ""))
        except (json.JSONDecodeError, AttributeError):
            pass
    lower = text.lower()
    passed = any(w in lower for w in ("pass", "approved", "meets criteria", "satisfactory"))
    return passed, text


def _user_confirmed_draft(text: str) -> bool:
    """Detect a simple confirmation reply from the user."""
    lower = text.lower().strip()
    confirm_words = {"confirm", "yes", "approve", "ok", "looks good", "finalize", "accept"}
    return lower in confirm_words or lower.startswith("confirm") or lower.startswith("yes, ")


# ---------------------------------------------------------------------------
# Workflow state
# ---------------------------------------------------------------------------


@dataclass
class WorkflowState:
    question: str
    conversation_history: str = ""
    reference_files_context: str = ""
    # Persisted across turns via STATE marker
    phase: str = "analysis"   # analysis | user_review | pdf
    info_round: int = 0       # how many times Analysis has asked the user
    info_sufficient: bool = False
    info_gaps: str = ""
    draft: str = ""
    rewrite_round: int = 0    # how many automated rewrites have occurred
    review_passed: bool = False

    def full_context(self) -> str:
        parts: list[str] = []
        if self.reference_files_context:
            parts.append(f"Reference files:\n{self.reference_files_context}")
        if self.conversation_history:
            parts.append(f"Conversation history:\n{self.conversation_history}")
        parts.append(f"Current message: {self.question}")
        return "\n\n".join(parts)

    def to_marker(self) -> dict:
        return {
            "phase": self.phase,
            "info_round": self.info_round,
            "info_sufficient": self.info_sufficient,
            "info_gaps": self.info_gaps,
            "draft": self.draft,
            "rewrite_round": self.rewrite_round,
        }


# ---------------------------------------------------------------------------
# Executors
# ---------------------------------------------------------------------------


class InputExecutor(Executor):
    """Ingress: loads reference files from blob storage and reconstructs
    workflow phase from the last STATE marker in the message thread.

    The full chat thread arrives every turn; persistent state (phase, round
    counts, draft) is encoded as STATE markers in prior assistant messages.
    """

    def __init__(
        self,
        *,
        storage_account_url: str,
        container_name: str,
        id: str = "input",
    ) -> None:
        super().__init__(id=id)
        self._storage_account_url = storage_account_url
        self._container_name = container_name

    def _storage_auth_mode(self) -> str:
        return os.environ.get("AZURE_STORAGE_AUTH_MODE", "managed_identity").strip().lower()

    async def _load_reference_files(self, container_name: str) -> str:
        if not self._storage_account_url or not container_name:
            return ""
        credential: DefaultAzureCredential | None = None
        try:
            auth_mode = self._storage_auth_mode()
            if auth_mode == "account_key":
                account_key = os.environ.get("AZURE_STORAGE_ACCOUNT_KEY", "")
                if not account_key:
                    raise ValueError(
                        "AZURE_STORAGE_ACCOUNT_KEY is required when AZURE_STORAGE_AUTH_MODE=account_key"
                    )
                service_client = BlobServiceClient(
                    account_url=self._storage_account_url, credential=account_key
                )
            elif auth_mode == "managed_identity":
                credential = DefaultAzureCredential()
                service_client = BlobServiceClient(
                    account_url=self._storage_account_url,
                    credential=credential,
                )
            else:
                raise ValueError(
                    "AZURE_STORAGE_AUTH_MODE must be managed_identity or account_key"
                )

            async with service_client:
                container = service_client.get_container_client(container_name)
                parts: list[str] = []
                async for blob in container.list_blobs():
                    blob_client = container.get_blob_client(blob.name)
                    stream = await blob_client.download_blob()
                    raw = await stream.readall()
                    text = self._extract_text(blob.name, raw)
                    if text:
                        parts.append(f"--- {blob.name} ---\n{text}")
                return "\n\n".join(parts)
        except Exception as exc:
            logger.warning("Reference file loading failed: %s", exc)
            return ""
        finally:
            if credential is not None:
                await credential.close()

    def _extract_text(self, filename: str, raw: bytes) -> str | None:
        """Extract readable text from common document formats.

        DOCX files are ZIP archives of XML, so decoding their raw bytes as UTF-8
        produces garbage. PDFs are also binary. This helper turns supported
        formats into plain text before the prompt is built.
        """
        ext = os.path.splitext(filename)[-1].lower()
        try:
            if ext == ".docx" and DocxDocument is not None:
                doc = DocxDocument(BytesIO(raw))
                paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
                return "\n".join(paragraphs)
            if ext == ".pdf" and PdfReader is not None:
                reader = PdfReader(BytesIO(raw))
                chunks: list[str] = []
                for page in reader.pages:
                    page_text = page.extract_text()
                    if page_text:
                        chunks.append(page_text)
                return "\n\n".join(chunks)
            if ext in {".md", ".txt", ".json", ".yaml", ".yml", ".csv", ".py"}:
                return raw.decode("utf-8", errors="replace")
            # Best-effort fallback for any other file type.
            return raw.decode("utf-8", errors="replace")
        except Exception as exc:
            logger.warning("Could not extract text from %s: %s", filename, exc)
            return None

    @handler
    async def ingest(
        self, messages: list[Message], ctx: WorkflowContext[WorkflowState]
    ) -> None:
        persisted = _extract_persisted_state(messages) or {}

        # Extract the latest user message
        question = ""
        last_user_idx = -1
        for idx in range(len(messages) - 1, -1, -1):
            text = (messages[idx].text or "").strip()
            if messages[idx].role == "user" and text:
                question = _strip_markers(text)
                last_user_idx = idx
                break
        if not question:
            question = " ".join(
                (m.text or "").strip() for m in messages if m.text
            ).strip()

        # Build conversation history from all turns except the current question
        prior_turns: list[tuple[str, str]] = []
        for idx, msg in enumerate(messages):
            if idx == last_user_idx:
                continue
            text = (msg.text or "").strip()
            if not text:
                continue
            text = _strip_markers(text)
            if not text:
                continue
            role = "user" if msg.role == "user" else "assistant"
            prior_turns.append((role, text))
        conversation_history = "\n".join(f"{r}: {t}" for r, t in prior_turns)

        selected_container = _selected_reference_container(
            messages, self._container_name
        )
        reference_files_context = await self._load_reference_files(selected_container)

        state = WorkflowState(
            question=question,
            conversation_history=conversation_history,
            reference_files_context=reference_files_context,
            phase=persisted.get("phase", "analysis"),
            info_round=persisted.get("info_round", 0),
            info_sufficient=persisted.get("info_sufficient", False),
            info_gaps=persisted.get("info_gaps", ""),
            draft=persisted.get("draft", ""),
            rewrite_round=persisted.get("rewrite_round", 0),
        )
        await ctx.send_message(state)


class AnalysisExecutor(Executor):
    """Reviews reference files and conversation to determine information
    sufficiency. Asks targeted questions when info is lacking (up to
    MAX_INFO_ROUNDS). Passes collected context to WriterExecutor when ready.
    """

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
            ctx, "Analysis", "in-progress", "Analyzing available information"
        )

        prompt = state.full_context()
        if state.info_gaps:
            prompt += f"\n\nPreviously identified gaps:\n{state.info_gaps}"
        prompt += (
            f"\n\nInformation collection round: {state.info_round + 1} of {MAX_INFO_ROUNDS}"
        )

        result = await self._agent.run(prompt)
        sufficient, gaps, questions = _parse_analysis_response(result.text or "")
        rounds_exhausted = state.info_round >= MAX_INFO_ROUNDS - 1

        if sufficient or rounds_exhausted:
            state.info_sufficient = sufficient
            state.info_gaps = gaps
            detail = (
                "Information sufficient — proceeding to document drafting"
                if sufficient
                else f"Proceeding with gaps after {MAX_INFO_ROUNDS} rounds"
            )
            await _emit_progress(ctx, "Analysis", "completed", detail)
            await ctx.send_message(state)
        else:
            # Ask the user for missing information and end this turn
            state.info_round += 1
            state.info_gaps = gaps
            await _emit_progress(
                ctx,
                "Analysis",
                "pending",
                f"Round {state.info_round}: requesting additional information",
            )
            await _emit_final_output(ctx, questions or result.text or "")
            # Persist state so the next turn resumes analysis
            await ctx.yield_output(_embed_state(state.to_marker()))


class WriterExecutor(Executor):
    """Generates the OE document draft from the collected context and analysis.
    On reviewer-requested rewrites, incorporates the review feedback.
    """

    def __init__(self, agent: SupportsAgentRun, id: str = "writer") -> None:
        super().__init__(id=id)
        self._agent = agent

    @handler
    async def write(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        is_revision = state.rewrite_round > 0
        await _emit_progress(
            ctx,
            "Document Writing",
            "revision" if is_revision else "in-progress",
            (
                f"Revising draft (attempt {state.rewrite_round})"
                if is_revision
                else "Drafting OE document"
            ),
        )

        prompt = state.full_context()
        if state.info_gaps:
            prompt += (
                f"\n\nInformation gaps — do not invent; flag as unavailable:\n{state.info_gaps}"
            )
        if state.draft and is_revision:
            prompt += f"\n\nPrevious draft to revise:\n{state.draft}"

        result = await self._agent.run(prompt)
        state.draft = result.text or ""
        state.review_passed = False  # reset for this new draft
        await _emit_progress(ctx, "Document Writing", "completed")
        await ctx.send_message(state)


class ReviewerExecutor(Executor):
    """Evaluates the OE document against quality criteria.
    On failure, sends the draft back to WriterExecutor with feedback (up to
    MAX_REWRITES). On approval (or exhausted rewrites), presents the draft to
    the user and ends the turn.
    """

    def __init__(self, agent: SupportsAgentRun, id: str = "reviewer") -> None:
        super().__init__(id=id)
        self._agent = agent

    @handler
    async def review(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx, "Quality Review", "in-progress", "Reviewing document quality"
        )

        result = await self._agent.run(
            f"Document to review:\n{state.draft}\n\nContext:\n{state.full_context()}"
        )
        passed, feedback = _parse_review_response(result.text or "")
        rewrites_exhausted = state.rewrite_round >= MAX_REWRITES

        if passed or rewrites_exhausted:
            status = "approved" if passed else f"max rewrites ({MAX_REWRITES}) reached"
            await _emit_progress(ctx, "Quality Review", "completed", status)
            state.review_passed = True
            state.phase = "user_review"
            presentation = (
                "Here is your OE document draft for review:\n\n"
                f"{state.draft}\n\n"
                "---\n"
                "Please review the document above. "
                "Reply **confirm** to proceed to final PDF generation, "
                "or describe any changes or refinements you would like."
            )
            await _emit_final_output(ctx, presentation)
            # Persist state so the next turn routes to UserReviewExecutor
            await ctx.yield_output(_embed_state(state.to_marker()))
        else:
            await _emit_progress(
                ctx,
                "Quality Review",
                "revision",
                f"Revision {state.rewrite_round + 1} requested",
            )
            state.rewrite_round += 1
            # Append feedback so WriterExecutor incorporates it in the next draft
            state.draft = f"{state.draft}\n\n---REVIEW FEEDBACK---\n{feedback}"
            await ctx.send_message(state)


class UserReviewExecutor(Executor):
    """Handles the user's response after reviewing the presented draft.
    Routes to PDFExecutor on confirmation or back to AnalysisExecutor for
    iterative refinement.
    """

    def __init__(self, id: str = "user_review") -> None:
        super().__init__(id=id)

    @handler
    async def handle_response(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[WorkflowState, str | AgentResponseUpdate],
    ) -> None:
        if _user_confirmed_draft(state.question):
            await _emit_progress(
                ctx, "User Review", "completed", "Draft confirmed — generating PDF"
            )
            state.phase = "pdf"
            await ctx.send_message(state)
        else:
            await _emit_progress(
                ctx,
                "User Review",
                "revision",
                "Refinement requested — returning to analysis",
            )
            # Reset round counters so the refinement loop runs fresh
            state.phase = "analysis"
            state.info_round = 0
            state.rewrite_round = 0
            state.review_passed = False
            await ctx.send_message(state)


class PDFExecutor(Executor):
    """Generates the final PDF from the confirmed draft and delivers it to
    the user. Replace the placeholder body with the actual PDF service call.
    """

    def __init__(self, id: str = "pdf") -> None:
        super().__init__(id=id)

    @handler
    async def generate(
        self,
        state: WorkflowState,
        ctx: WorkflowContext[Never, str | AgentResponseUpdate],
    ) -> None:
        await _emit_progress(
            ctx, "PDF Generation", "in-progress", "Generating final PDF document"
        )

        # TODO: replace with actual PDF generation (e.g. a PDF microservice or
        #       Azure Document Intelligence) and return a download URL.
        await _emit_final_output(
            ctx,
            "Your OE document has been finalized and is ready for download.\n\n"
            f"{state.draft}\n\n"
            "[PDF generation placeholder — wire up your PDF service here]",
        )
        await _emit_progress(ctx, "PDF Generation", "completed", "PDF ready for download")


# ---------------------------------------------------------------------------
# Workflow factory
# ---------------------------------------------------------------------------


def build_oexcelerate_workflow(
    factory: AgentFactory, *, user_scope: str | None = None
):
    """Build and return the OEXcelerate multi-agent workflow DAG.

    ``user_scope`` is accepted for compatibility with the hosted and DevUI
    entry points.  Per-request scope resolution is handled by the memory
    providers, so this workflow factory does not need to consume it directly.

    Flow per turn:
      Input → (phase switch)
        analysis   → Analysis ──→ Writer → Reviewer ↔ Writer (loop, ≤MAX_REWRITES)
                                               ↓ approved / max rewrites
                                   [yield draft to user, end turn, phase=user_review]
        user_review → UserReview → Analysis  (user requests refinement)
                                 → PDF       (user confirms)
        pdf        → PDF
    """
    analysis = AnalysisExecutor(build_analysis_agent(factory))
    writer = WriterExecutor(build_writer_agent(factory))
    reviewer = ReviewerExecutor(build_reviewer_agent(factory))
    user_review = UserReviewExecutor()
    pdf = PDFExecutor()
    ingress = InputExecutor(
        storage_account_url=os.environ.get("AZURE_STORAGE_ACCOUNT_URL", ""),
        container_name=os.environ.get("AZURE_STORAGE_CONTAINER_NAME", ""),
    )

    return (
        WorkflowBuilder(start_executor=ingress, max_iterations=30)
        # Route from ingress based on the persisted phase
        .add_switch_case_edge_group(
            ingress,
            [
                Case(
                    condition=lambda s: s.phase == "user_review",
                    target=user_review,
                ),
                Case(
                    condition=lambda s: s.phase == "pdf",
                    target=pdf,
                ),
                Default(target=analysis),  # "analysis" phase and first turn
            ],
        )
        # Analysis → Writer (info sufficient or rounds exhausted)
        .add_edge(analysis, writer)
        # Writer → Reviewer → Writer loop (automated quality review)
        .add_edge(writer, reviewer)
        .add_edge(
            reviewer,
            writer,
            condition=lambda s: not s.review_passed,
        )
        # UserReview → Analysis (refinement) or PDF (confirmed)
        .add_edge(
            user_review,
            analysis,
            condition=lambda s: s.phase == "analysis",
        )
        .add_edge(
            user_review,
            pdf,
            condition=lambda s: s.phase == "pdf",
        )
        .build()
    )

