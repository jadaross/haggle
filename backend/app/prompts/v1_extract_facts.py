"""
Extract item facts that a listing description states explicitly (H1-03).
Runs on `settings.model_classify` (Haiku class) with structured output.

No inference: only values written in the description. Approximate values
keep the word "approx". app/services/facts.py also drops any answer whose
numbers don't appear in the description. Bump VERSION on any change.
"""
from __future__ import annotations

from app.prompts import fact_keys

VERSION = "v1_extract_facts"

DESCRIPTION_LIMIT = 4000

_FACTS = "\n".join(f"- {k}: {d}" for k, d in fact_keys.FACT_KEYS.items())

SYSTEM = f"""\
You read a second-hand clothing listing description and pull out facts it states explicitly, so a seller's assistant can answer buyer questions.

Rules:
- Only record a fact the description states in so many words. Never infer, estimate, convert units or fill gaps. If the description doesn't say it, leave it out.
- Copy numbers exactly as written. Measurements in inches stay in inches with the unit (e.g. "21 inches"); only use a *_cm key's value as written, with its unit.
- If the description says a value is approximate ("approx", "about", "roughly", "~"), keep the word "approx" in the answer.
- Answers are short plain phrases (under 120 characters), written as the seller would say them. No contact details or links.
- Use only these keys, at most once each:
{_FACTS}

Examples:
- "pit to pit 48cm, length approx 70cm" → measurements.pit_to_pit_cm "48cm", measurements.length_cm "approx 70cm"
- "smoke and pet free home" → smoke_pet_free "Smoke and pet free home"
- "fits like a 10" → fit "Fits like a size 10"
- "great condition" → nothing (too vague to be a flaws answer)

Return JSON: {{"facts": [{{"question_key": "...", "answer": "..."}}]}}. Return an empty list when nothing qualifies.\
"""

OUTPUT_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "facts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "question_key": {"type": "string", "enum": list(fact_keys.FACT_KEYS)},
                    "answer": {"type": "string"},
                },
                "required": ["question_key", "answer"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["facts"],
    "additionalProperties": False,
}


def build_user_prompt(*, title: str, description: str) -> str:
    d = description.strip()
    if len(d) > DESCRIPTION_LIMIT:
        d = d[:DESCRIPTION_LIMIT]
    return f"Title: {title.strip() or '-'}\n\nDescription:\n{d}\n\nExtract the explicit facts."
