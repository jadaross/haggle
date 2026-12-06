"""
Shared texting style for every buyer-facing message (openers, bundle openers,
offer notes, replies). The seller asked for casual, human, low-pressure messages:
lowercase is fine, light punctuation, the item named the way a person would say
it, no emojis, "x" now and then, and none of the stiff assistant phrases.

BANNED_PHRASES is enforced in code (drafts.check_style / next_action.validate_reply):
a draft that uses one is regenerated once; if the second one still does, it is kept
(style is not a reason to drop a lead).

Changing STYLE changes every prompt that includes it: bump each of their VERSIONs.
"""
from __future__ import annotations

import random
import re

STYLE = """\
Voice (this matters most):
- Write like a normal person texting on their phone, relaxed and a bit lazy with grammar. Not a shop, not customer service.
- Lowercase is fine, including the first letter. No full stop at the end. Commas are optional. Contractions always.
- Keep it short: usually 5 to 15 words, one idea per message.
- Name the item casually the way you'd say it out loud ("the levis", "the green cardi", "the trainers"), never the full listing title.
- Greetings, when you use one, vary between "hey", "heyy" and "hiya". Replies in an ongoing chat usually skip the greeting.
- Follow the greeting and sign-off instruction given with the message exactly.
- Write whole-pound prices without pence ("£24", not "£24.00").
- No emojis. No exclamation marks except at most one, rarely. No em dashes or en dashes.
- No forced slang ("ngl", "fr", "bestie"), no sales talk, no pressure, no chasing.
- Never use these or anything like them: "let me know if you're interested", "let me know", "feel free", "don't hesitate", "I'd be happy to", "happy to help", "I noticed", "I saw you liked", "thank you for your interest", "great question", "absolutely", "kindly", "please note", "item", "listing", "post".

Examples of the tone only, for other things (never reuse their wording, facts or numbers; write your own):
- hiya the green cardi's still here if you want it, open to offers
- heyy could do the boots a bit cheaper if you're keen
- yep still got it
- yeah no problem
- let me have a look and get back to you
- can't quite do that sorry, sent you an offer
- course, reserved for you x
- no worries x\
"""

# Phrases that make a message read as written by a bot. Matched case-insensitively on word boundaries.
BANNED_PHRASES = [
    "let me know if you're interested",
    "let me know if you are interested",
    "feel free",
    "don't hesitate",
    "do not hesitate",
    "i'd be happy to",
    "i would be happy to",
    "happy to help",
    "i noticed",
    "i saw you liked",
    "i see you liked",
    "liked my post",
    "thank you for your interest",
    "thanks for your interest",
    "great question",
    "absolutely",
    "kindly",
    "please note",
    "rest assured",
]
_BANNED = [re.compile(r"\b" + re.escape(p).replace("'", "['’]") + r"\b", re.I) for p in BANNED_PHRASES]

# Emoji and pictographs (the seller never uses them); stripped deterministically, no regeneration.
EMOJI = re.compile(
    "[\U0001F000-\U0001FAFF\U00002600-\U000027BF\U0001F1E6-\U0001F1FF\U00002B00-\U00002BFF️‍]+"
)

VOICE_EXAMPLES_MAX = 10
VOICE_EXAMPLE_CHARS = 300


GREETINGS = ("hey", "heyy", "hiya")
X_RATE = 1 / 3  # the seller signs off with "x" sometimes, not always


# Different ways into a first message, so buyers of the same thing don't all get the same sentence.
OPENER_ANGLES = (
    "Say it's still here if they want it.",
    "Ask if they're still after it.",
    "Keep it to a few words.",
    "Say you could do a bit off if there's room to negotiate, else that it's still here.",
    "Mention one small true detail from the description, briefly.",
)


def variation(seed: str, *, greet: bool) -> str:
    """Per-message greeting and sign-off, picked in code (the model alone repeats itself).

    Seeded so a regenerated draft for the same lead or buyer message keeps the same choice.
    """
    rng = random.Random(seed)
    if greet:
        g = rng.choice(GREETINGS + (None,))
        hello = f'Start with "{g}".' if g else "No greeting, just start."
    else:
        hello = "No greeting."
    bye = 'End with " x".' if rng.random() < X_RATE else 'Don\'t end with "x".'
    angle = f" {rng.choice(OPENER_ANGLES)}" if greet else ""
    return f"\n\nFor this message: {hello} {bye}{angle}"


def stiff_phrases(text: str) -> list[str]:
    """Banned phrases found in `text` (empty when it reads fine)."""
    return [p for p, rx in zip(BANNED_PHRASES, _BANNED) if rx.search(text)]


def style_feedback(found: list[str]) -> str:
    quoted = ", ".join(f'"{p}"' for p in found)
    return (
        f"\n\nYour previous draft sounded like a bot ({quoted}). Rewrite it the way a person casually texts: "
        "shorter, relaxed, none of those phrases. Every other rule still applies."
    )


def voice_block(examples: list[str] | None) -> str:
    """The seller's own past messages, appended to the user prompt so drafts match their voice."""
    clean = [e.strip()[:VOICE_EXAMPLE_CHARS] for e in (examples or []) if e and e.strip()][:VOICE_EXAMPLES_MAX]
    if not clean:
        return ""
    lines = "\n".join(f"- {e}" for e in clean)
    return (
        "\n\nMessages the seller has written themselves. Match their voice closely (casing, punctuation, length, "
        "sign-offs, words they use), but never copy prices, facts or details from them:\n" + lines
    )
