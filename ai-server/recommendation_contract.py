"""Bounded recommendation inputs; source references are supplied by the trusted API."""
from typing import Literal
from uuid import UUID

from pydantic import Field, model_validator

from full_tracking_control import Input, JobInput, Source


class AnalysisRange(Input):
    startSeconds: float = Field(ge=0, strict=True)
    endSeconds: float = Field(gt=0, strict=True)

    @model_validator(mode='after')
    def ordered(self):
        if self.endSeconds - self.startSeconds < 30 - 1e-9:
            raise ValueError('Analysis range requires at least 30 seconds')
        return self


class RecommendationInput(Input):
    purpose: str = Field(min_length=1, max_length=1000)
    focus: str | None = Field(default=None, max_length=200)
    signals: list[Literal['speech', 'visual', 'music', 'screen']] = Field(default_factory=lambda: ['speech', 'visual'], max_length=4)
    targetCount: int = Field(default=5, ge=1, le=10)
    analysisRange: AnalysisRange | None = None

    @model_validator(mode='before')
    @classmethod
    def explicit_range(cls, value):
        if isinstance(value, dict) and 'analysisRange' in value and value['analysisRange'] is None:
            raise ValueError('Omit analysisRange to analyze the whole source')
        return value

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

    @model_validator(mode='after')
    def source_range(self):
        if self.input.analysisRange is not None and self.input.analysisRange.endSeconds > self.source.duration:
            raise ValueError('Analysis range exceeds the registered source')
        return self


class ResultInput(JobInput):
    resultVersion: int | None = Field(default=None, ge=1, le=10000)
