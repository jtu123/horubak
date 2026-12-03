"""Bounded recommendation inputs; source references are supplied by the trusted API."""
from typing import Literal
from uuid import UUID

from pydantic import Field, model_validator

from full_tracking_control import Input, JobInput, Source


class RecommendationInput(Input):
    purpose: str = Field(min_length=1, max_length=1000)
    focus: str | None = Field(default=None, max_length=200)
    signals: list[Literal['speech', 'visual', 'music', 'screen']] = Field(default_factory=lambda: ['speech', 'visual'], max_length=4)
    targetCount: int = Field(default=5, ge=1, le=10)

    @model_validator(mode='after')
    def bounded(self):
        self.purpose = self.purpose.strip()
        self.focus = (self.focus.strip() or None) if self.focus else None
        self.signals = sorted(set(self.signals or ['speech', 'visual']))
        if not self.purpose or not {'visual', 'screen'}.intersection(self.signals):
            raise ValueError('Visual evidence is required for multimodal recommendations')
        return self


class Dependency(Input):
    jobId: UUID
    sourceSha256: str = Field(pattern='^[a-f0-9]{64}$')


class CreateInput(JobInput):
    source: Source
    input: RecommendationInput
    transcript: Dependency | None = None
    tracking: Dependency | None = None


class ResultInput(JobInput):
    resultVersion: int | None = Field(default=None, ge=1, le=10000)
