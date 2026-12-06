"""Casual texting style (app/prompts/style.py): stiff phrases, emoji stripping, voice examples, rewrite rules."""
from __future__ import annotations

import pytest

from app.prompts import style, v1_reply, v2_bundle_opener, v2_offer_note, v2_opening
from app.services import next_action
from app.services.drafts import tidy
from tests.conftest import RAW_KEY
from tests.test_next_action import classified, req_for
from tests.v2_payloads import draft_request, reply

H = {"X-API-Key": RAW_KEY}


@pytest.mark.parametrize(
    "text,found",
    [
        ("Hey, I saw you liked my post. Let me know if you're interested.", ["let me know if you're interested", "i saw you liked", "liked my post"]),
        ("Let me know if you’re interested", ["let me know if you're interested"]),  # curly apostrophe
        ("Feel free to make an offer", ["feel free"]),
        ("Absolutely, I'd be happy to help", ["i'd be happy to", "happy to help", "absolutely"]),
        ("hiya, the levis are still here if you want them, open to offers x", []),
        ("yep still got it", []),
        ("let me have a look and get back to you", []),
    ],
)
def test_stiff_phrases(text, found):
    assert style.stiff_phrases(text) == found


def test_tidy_strips_emojis_and_dashes():
    assert tidy("still got it 😊 x") == "still got it x"
    assert tidy("sent you an offer 🙂👍") == "sent you an offer"
    assert tidy("still here — open to offers") == "still here, open to offers"
    assert tidy("£12 for the levis ❤️") == "£12 for the levis"


def test_voice_block():
    assert style.voice_block(None) == "" and style.voice_block(["  ", ""]) == ""
    block = style.voice_block(["heyy yeah still got it x", "can do £10 if u want"] + ["x"] * 20)
    assert "heyy yeah still got it x" in block and "never copy prices" in block
    assert block.count("\n- ") == style.VOICE_EXAMPLES_MAX
    assert len(style.voice_block(["a" * 1000])) < 600


def test_every_buyer_facing_prompt_carries_the_style():
    for system in (v2_opening.SYSTEM, v2_offer_note.SYSTEM, v2_bundle_opener.SYSTEM, v1_reply.SYSTEM):
        assert style.STYLE in system
        assert "No emojis" in system and '"hey", "heyy" and "hiya"' in system
    assert "Start with \"Hey!\"" not in v2_opening.SYSTEM + v2_bundle_opener.SYSTEM
    assert "emoji at most" not in v2_offer_note.SYSTEM
    examples = style.STYLE[style.STYLE.index("Examples of the tone"):]
    assert "£" not in examples  # the tone examples never carry a price the model could copy


def test_variation_is_seeded_and_varies():
    assert style.variation("n-1", greet=True) == style.variation("n-1", greet=True)
    many = {style.variation(f"n-{i}", greet=True) for i in range(200)}
    assert len(many) > 20
    xs = sum('End with " x"' in style.variation(f"n-{i}", greet=True) for i in range(600))
    assert 120 < xs < 280  # about one in three
    assert any("No greeting, just start" in v for v in many) and any('Start with "hiya"' in v for v in many)
    assert "No greeting." in style.variation("c-1", greet=False) and "Ask if" not in style.variation("c-1", greet=False)


# ── drafts (/v2/leads/draft) ──


@pytest.mark.db
async def test_stiff_opener_is_rewritten_once(client, api_key, fake_claude):
    fake_claude.structured_queue += [reply("Hey, I saw you liked my post. Let me know if you're interested."), reply("hiya the jeans are still here if you want them x")]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("s-1"))
    assert r.status_code == 200, r.text
    assert r.json()["message_text"] == "hiya the jeans are still here if you want them x"
    assert "sounded like a bot" in fake_claude.calls[1]["user"] and '"liked my post"' in fake_claude.calls[1]["user"]


@pytest.mark.db
async def test_stiff_twice_is_still_sent_not_dropped(client, api_key, fake_claude):
    fake_claude.structured_queue += [reply("Feel free to make an offer"), reply("Feel free to ask anything 😊")]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("s-2"))
    assert r.status_code == 200, r.text
    assert r.json()["message_text"] == "Feel free to ask anything"
    assert len(fake_claude.calls) == 2


@pytest.mark.db
async def test_stiff_first_draft_kept_when_rewrite_breaks_the_floor(client, api_key, fake_claude):
    fake_claude.structured_queue += [reply("Feel free to make an offer"), reply("could do £10 x", implied=10)]
    r = await client.post("/v2/leads/draft", headers=H, json=draft_request("s-3"))
    assert r.status_code == 200, r.text
    assert r.json()["message_text"] == "Feel free to make an offer"


@pytest.mark.db
async def test_voice_examples_reach_the_prompt(client, api_key, fake_claude):
    fake_claude.structured_queue.append(reply("heyy still got these x"))
    body = draft_request("s-4")
    body["seller"]["voice_examples"] = ["heyy yeah still got it x", "can do a lil cheaper if u want"]
    r = await client.post("/v2/leads/draft", headers=H, json=body)
    assert r.status_code == 200, r.text
    assert "can do a lil cheaper if u want" in fake_claude.calls[0]["user"]


@pytest.mark.db
async def test_voice_examples_are_limited(client, api_key):
    body = draft_request("s-5")
    body["seller"]["voice_examples"] = ["x"] * 11
    assert (await client.post("/v2/leads/draft", headers=H, json=body)).status_code == 422


# ── replies (next-action) ──

async def test_stiff_reply_is_rewritten(fake_claude):
    fake_claude.structured_queue = [classified("availability"), {"reply_text": "Absolutely, it's still available!"}, {"reply_text": "yep still got it"}]
    out = await next_action.decide_next_action(req_for("is this still available?"), persona=None, tiers=None)
    assert out["reply_text"] == "yep still got it"
    assert "sounded like a bot" in fake_claude.calls[2]["user"]


async def test_stiff_reply_kept_rather_than_needs_human(fake_claude):
    fake_claude.structured_queue = [classified("availability"), {"reply_text": "Absolutely, still here 😊"}, {"reply_text": "Absolutely it is"}]
    out = await next_action.decide_next_action(req_for("is this still available?"), persona=None, tiers=None)
    assert out["reply_text"] == "Absolutely it is" and not out["needs_human"]


async def test_reply_voice_examples(fake_claude):
    fake_claude.structured_queue = [classified("availability"), {"reply_text": "yep still got it"}]
    r = req_for("is this still available?")
    r.seller.voice_examples = ["omg yes still here x"]
    await next_action.decide_next_action(r, persona=None, tiers=None)
    assert "omg yes still here x" in fake_claude.calls[1]["user"]
