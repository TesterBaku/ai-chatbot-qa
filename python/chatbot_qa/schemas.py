"""The chat API's response contract in pydantic, mirroring the zod schemas in lib/schemas.ts."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

SourceId = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]+$")]


class ChatResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    answer: str = Field(min_length=1)
    sources: list[SourceId] = Field(max_length=3)
    refused: bool
    provider: Literal["mock", "ollama"]
    latencyMs: int = Field(ge=0)

    @model_validator(mode="after")
    def refused_answers_cite_nothing(self) -> "ChatResponse":
        if self.refused and self.sources:
            raise ValueError("A refused answer must not cite sources.")
        if not self.refused and not self.sources:
            raise ValueError("An answer that is not refused must cite at least one source.")
        return self


class ErrorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    error: str = Field(min_length=1)
