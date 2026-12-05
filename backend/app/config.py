from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    anthropic_api_key: str
    database_url: str
    haggle_secret_key: str

    @field_validator("database_url")
    @classmethod
    def _coerce_async_driver(cls, v: str) -> str:
        if v.startswith("postgres://"):
            v = "postgresql://" + v[len("postgres://") :]
        if v.startswith("postgresql://") and not v.startswith("postgresql+"):
            v = "postgresql+asyncpg://" + v[len("postgresql://") :]
        return v

    # Server-side hard cap regardless of user config
    hard_daily_cap: int = 50

    # v1 (/events/favourite, deprecated) keeps its original model.
    claude_model: str = "claude-sonnet-4-6"
    # v2 models per task (H0-07). Drafting: Sonnet class. Classification (H1-02): Haiku class.
    model_draft: str = "claude-sonnet-5-5"
    model_classify: str = "claude-haiku-5-5"
    # Short casual messages don't need deep thinking.
    draft_effort: str = "low"
    log_level: str = "INFO"

    # Minimum gap between sends (seconds) even if multiple events fire at once
    min_inter_message_gap_seconds: int = 180  # 3 minutes


settings = Settings()
