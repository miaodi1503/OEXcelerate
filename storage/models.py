from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal

Phase = Literal["analysis", "user_review", "pdf"]


@dataclass(slots=True)
class OEDocumentSession:
    """Persistent record of a single OE document authoring session."""

    session_id: str
    created_at: datetime
    updated_at: datetime
    # Mirrors WorkflowState fields that must survive storage round-trips
    phase: Phase = "analysis"
    info_round: int = 0
    info_sufficient: bool = False
    info_gaps: str = ""
    draft: str = ""
    rewrite_round: int = 0
    review_passed: bool = False
    final_draft: str = ""  # set when user confirms the document

    @classmethod
    def new(cls) -> OEDocumentSession:
        now = datetime.now(timezone.utc)
        return cls(session_id=uuid.uuid4().hex, created_at=now, updated_at=now)

    def touch(self) -> None:
        self.updated_at = datetime.now(timezone.utc)

    def as_dict(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "created_at": self.created_at.isoformat(),
            "updated_at": self.updated_at.isoformat(),
            "phase": self.phase,
            "info_round": self.info_round,
            "info_sufficient": self.info_sufficient,
            "info_gaps": self.info_gaps,
            "draft": self.draft,
            "rewrite_round": self.rewrite_round,
            "review_passed": self.review_passed,
            "final_draft": self.final_draft,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> OEDocumentSession:
        return cls(
            session_id=data["session_id"],
            created_at=datetime.fromisoformat(data["created_at"]),
            updated_at=datetime.fromisoformat(data["updated_at"]),
            phase=data.get("phase", "analysis"),
            info_round=data.get("info_round", 0),
            info_sufficient=data.get("info_sufficient", False),
            info_gaps=data.get("info_gaps", ""),
            draft=data.get("draft", ""),
            rewrite_round=data.get("rewrite_round", 0),
            review_passed=data.get("review_passed", False),
            final_draft=data.get("final_draft", ""),
        )


__all__ = ["OEDocumentSession", "Phase"]
