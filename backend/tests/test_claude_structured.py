"""generate_structured against a stand-in Anthropic client (no network)."""
from types import SimpleNamespace as NS

import anthropic
import httpx
import pytest

from app.services import claude_service


def _resp(text, stop_reason="end_turn", model="claude-sonnet-5-5"):
    return NS(
        content=[NS(type="thinking", thinking=""), NS(type="text", text=text)],
        stop_reason=stop_reason,
        stop_details=None,
        usage=NS(input_tokens=100, output_tokens=20),
        model=model,
    )


class FakeClient:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
        self.messages = NS(create=self._create("ga"))
        self.beta = NS(messages=NS(create=self._create("beta")))

    def _create(self, kind):
        def create(**kw):
            self.calls.append((kind, kw))
            r = self.responses.pop(0)
            if isinstance(r, Exception):
                raise r
            return r

        return create


@pytest.fixture
def client(monkeypatch):
    def install(*responses):
        c = FakeClient(responses)
        monkeypatch.setattr(claude_service, "_client", c)
        return c

    return install


def test_returns_parsed_json_with_schema_and_fallback(client):
    c = client(_resp('{"message_text": "Hey!", "mentions_price": false, "implied_price": null}'))
    r = claude_service.generate_structured("sys", "user", {"type": "object"}, model="claude-sonnet-5-5")
    assert r.data["message_text"] == "Hey!" and r.input_tokens == 100
    kind, kw = c.calls[0]
    assert kind == "beta" and kw["fallbacks"] == "default" and kw["betas"] == ["server-side-fallback-2026-07-01"]
    assert kw["output_config"]["format"] == {"type": "json_schema", "schema": {"type": "object"}}
    assert kw["output_config"]["effort"] == "low"
    assert "temperature" not in kw and "thinking" not in kw


def test_haiku_uses_plain_messages_api(client):
    c = client(_resp('{"a": 1}', model="claude-haiku-5-5"))
    claude_service.generate_structured("s", "u", model="claude-haiku-5-5")
    kind, kw = c.calls[0]
    assert kind == "ga" and "fallbacks" not in kw and "format" not in kw["output_config"]


def test_retries_once_on_bad_json(client):
    c = client(_resp('{"message_text": "Hey', stop_reason="max_tokens"), _resp('{"ok": true}'))
    r = claude_service.generate_structured("s", "u", model="claude-sonnet-5-5")
    assert r.data == {"ok": True} and len(c.calls) == 2 and r.input_tokens == 200


def test_gives_up_after_second_bad_json(client):
    client(_resp("nope"), _resp("[1, 2]"))
    with pytest.raises(claude_service.StructuredGenerationError) as e:
        claude_service.generate_structured("s", "u", model="claude-sonnet-5-5")
    assert e.value.kind == "invalid_json"


def test_refusal_is_not_retried(client):
    c = client(_resp("", stop_reason="refusal"))
    with pytest.raises(claude_service.StructuredGenerationError) as e:
        claude_service.generate_structured("s", "u", model="claude-sonnet-5-5")
    assert e.value.kind == "refusal" and len(c.calls) == 1


def test_api_error_is_wrapped(client):
    req = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    client(anthropic.APIConnectionError(request=req))
    with pytest.raises(claude_service.StructuredGenerationError) as e:
        claude_service.generate_structured("s", "u", model="claude-sonnet-5-5")
    assert e.value.kind == "api_error"
