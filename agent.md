# Conversation Continuity — Design Notes

This document explains **how multi-turn conversation continuity works** for the
oexcelerate workflow now that history compaction has been removed.

## Native Foundry threading

Each turn, the browser accumulates the full conversation and sends it back to the
AG-UI translator ([app_agui.py](app_agui.py)), which forwards it to the Foundry
hosted agent's `POST /responses`. The Foundry platform threads that full message
history into every request, so the workflow ingress
([InputExecutor](agents/workflow.py)) receives the entire thread each turn.

The ingress rebuilds the prior turns from that thread and inlines them **verbatim**
into every stateless sub-agent call (see `WorkflowState.agent_input`). Inlining
once at the ingress means every sub-agent inherits the same conversation context,
so a question that refers back to a case shared several turns ago ("what's the
dose for that patient?") keeps its context.

There is no bespoke thread store, no Cosmos container, and no client-side
summarize-before-trim compaction: the platform's native threading is the single
source of conversation continuity.

## Components

- **Edge translator** ([app_agui.py](app_agui.py)) — stateless AG-UI ⇄ Responses
  bridge. Forwards each run verbatim; holds no history.
- **Workflow ingress** ([InputExecutor](agents/workflow.py)) — extracts the latest
  user question and inlines the earlier turns from the threaded message history.
- **Hosted server** ([app_hosted.py](app_hosted.py)) — resolves per-request memory
  scope from `x-agent-user-isolation-key` so each caller's memory stays private.
  It keeps no durable session state.

## Consequences

- No thread store, Cosmos container, RBAC, or extra APIM route to operate.
- The edge translator stays thin, stateless, and horizontally scalable.
- Conversation history is delivered and inlined verbatim, so nothing is
  summarized or dropped.
- Very long conversations grow the inlined context; if bounding becomes necessary,
  reintroduce a compaction step at the ingress rather than in the edge tier.

> Note: `conversation/compaction.py` (MAF `CompactionProvider` + history provider)
> remains — it is still used by the local DevUI ([app_devui.py](app_devui.py)),
> which accumulates a growing message history and can use the provider-based
> strategies.
