from __future__ import annotations

from agent_framework import (
    CompactionProvider,
    InMemoryHistoryProvider,
)
from agent_framework._compaction import (
    CharacterEstimatorTokenizer,
    SlidingWindowStrategy,
    SummarizationStrategy,
)
from agent_framework._sessions import HistoryProvider


def build_compaction_providers(client) -> tuple[HistoryProvider, CompactionProvider]:
    """Create a fresh history + compaction provider pair for one agent.
    Sliding window runs in the critical path (no LLM); summarization runs
    after the response (LLM cost)
    """
    history = InMemoryHistoryProvider(skip_excluded=True)
    compaction = CompactionProvider(
        before_strategy=SlidingWindowStrategy(keep_last_groups=12),
        after_strategy=SummarizationStrategy(client=client, target_count=6),
        tokenizer=CharacterEstimatorTokenizer(),
        history_source_id=history.source_id,
    )
    return history, compaction
