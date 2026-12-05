"""
Export the shared v2 models as JSON Schema to docs/schemas/*.json (H0-07).

    cd backend && python scripts/export_schemas.py          # write
    cd backend && python scripts/export_schemas.py --check  # fail if stale

The extension tests validate their fixtures against these files.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

from app.schemas.v2 import Buyer, Item, Msg  # noqa: E402

OUT = BACKEND.parent / "docs" / "schemas"
MODELS = {"item": Item, "buyer": Buyer, "msg": Msg}


def render(model) -> str:
    schema = model.model_json_schema(by_alias=True, mode="validation")
    schema = {"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": f"haggle/{model.__name__.lower()}.json", **schema}
    return json.dumps(schema, indent=2, sort_keys=False) + "\n"


def main(argv: list[str]) -> int:
    check = "--check" in argv
    OUT.mkdir(parents=True, exist_ok=True)
    stale = []
    for name, model in MODELS.items():
        path = OUT / f"{name}.json"
        text = render(model)
        if check:
            if not path.exists() or path.read_text() != text:
                stale.append(path.name)
        else:
            path.write_text(text)
            print(f"wrote {path.relative_to(BACKEND.parent)}")
    if stale:
        print("stale schemas (run scripts/export_schemas.py): " + ", ".join(stale))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
