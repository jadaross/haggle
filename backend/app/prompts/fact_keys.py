"""
Fixed vocabulary of item facts buyers ask about (H1-02; H1-03 stores answers).

The classifier may only name keys from this list as `missing_facts`, and the
fact sheet (H1-03) stores answers under the same keys. Exported to
docs/schemas/fact_keys.json by scripts/export_schemas.py; add keys at the end
and never rename one (stored answers are keyed by it).
"""
from __future__ import annotations

FACT_KEYS: dict[str, str] = {
    "measurements.pit_to_pit_cm": "Armpit to armpit across the front, in cm (tops, jackets).",
    "measurements.length_cm": "Length from the top of the shoulder (or waistband) to the hem, in cm.",
    "measurements.waist_cm": "Waist measured flat across, in cm (trousers, skirts).",
    "measurements.inseam_cm": "Inside leg from crotch to hem, in cm.",
    "measurements.rise_cm": "Rise from crotch seam to waistband, in cm.",
    "measurements.shoulder_cm": "Shoulder seam to shoulder seam, in cm.",
    "measurements.sleeve_cm": "Sleeve length from shoulder seam to cuff, in cm.",
    "measurements.insole_cm": "Insole length, in cm (shoes).",
    "fit": "How it fits: true to size, runs small or large, oversized, cropped.",
    "flaws": "Marks, stains, holes, bobbling, fading or other wear.",
    "authenticity": "Whether it is genuine, proof of purchase, tags or codes.",
    "material": "Fabric or material composition.",
    "postage": "Postage options, cost or when it can be sent.",
    "bundle": "Whether the seller does bundles or discounts on several items.",
    "colour_accuracy": "Whether the photos show the true colour.",
    "smoke_pet_free": "Whether it comes from a smoke-free or pet-free home.",
    "tags_attached": "Whether it is new with tags or has its original packaging.",
    "care": "Washing or care instructions.",
    "age": "How old it is or when it was bought.",
    "worn_count": "How often it has been worn.",
    "more_photos": "Extra photos (on the model, close-ups, labels).",
}


def export() -> dict:
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "haggle/fact_keys.json",
        "title": "FactKey",
        "description": "Fixed vocabulary of item fact keys (backend app/prompts/fact_keys.py).",
        "type": "string",
        "enum": list(FACT_KEYS),
        "x-descriptions": FACT_KEYS,
    }
