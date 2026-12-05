"""Synthetic v2 payloads (camelCase, as the extension sends them). Ids match the extension fixtures."""
from __future__ import annotations

import copy

ITEM = {
    "id": "9000001",
    "title": "Levi's 501 straight jeans",
    "price": 30.0,
    "currency": "GBP",
    "brand": "Levi's",
    "size": "W32 L32",
    "condition": "Very good",
    "description": "Classic 501s in mid wash. Worn a handful of times, no marks or fading. From a smoke-free home.",
    "category": "Jeans",
    "color": "Blue",
    "photos": ["https://images.example.test/9000001/1.jpg"],
    "url": "https://www.vinted.co.uk/items/9000001-levis-501",
    "favouriteCount": 7,
    "viewCount": 120,
    "isReserved": False,
    "isHidden": False,
    "isClosed": False,
    "listedAt": None,
}

SPARSE_ITEM = {
    **ITEM,
    "id": "9000002",
    "title": "Plain grey hoodie",
    "price": 8.0,
    "brand": None,
    "size": None,
    "condition": None,
    "description": None,
    "category": None,
    "color": None,
    "photos": [],
    "favouriteCount": None,
    "viewCount": None,
}

BUYER = {
    "id": "7000001",
    "login": "buyer_7000001",
    "feedbackCount": 12,
    "feedbackRating": 4.8,
    "itemCount": 30,
    "city": "Leeds",
    "lastLoggedInAt": "2026-12-01T10:00:00Z",
    "isPastBuyer": False,
}

NEW_BUYER = {**BUYER, "id": "7000002", "login": None, "feedbackCount": 0, "feedbackRating": None, "itemCount": 0, "city": None, "lastLoggedInAt": None}

MESSAGES = [
    {
        "id": "m1",
        "conversationId": "aaaaaaaa-0000-4000-8000-000000000001",
        "senderId": "7000001",
        "role": "buyer",
        "kind": "text",
        "text": "Hi, are these still available?",
        "createdAt": "2026-12-01T10:00:00Z",
    },
    {
        "id": None,
        "conversationId": "aaaaaaaa-0000-4000-8000-000000000001",
        "senderId": None,
        "role": "system",
        "kind": "system",
        "text": "Remember to keep payments on the platform.",
        "createdAt": "2026-12-01T10:00:01Z",
    },
    {
        "id": "m3",
        "conversationId": "aaaaaaaa-0000-4000-8000-000000000001",
        "senderId": "7000001",
        "role": "buyer",
        "kind": "offer",
        "text": "",
        "offer": {"price": 22.0, "currency": "GBP", "originalPrice": 30.0},
        "createdAt": "2026-12-01T10:01:00Z",
    },
]


def draft_request(lead_id: str = "n-1001", **overrides) -> dict:
    body = {
        "lead_id": lead_id,
        "item": copy.deepcopy(ITEM),
        "buyer": copy.deepcopy(BUYER),
        "conversation": None,
        "seller": {"floor_pct": 80, "persona": "Friendly student clearing out my wardrobe.", "bundle_tiers": [{"min_items": 2, "discount_pct": 10}]},
    }
    body.update(overrides)
    return body


def reply(text: str, implied=None, mentions=None) -> dict:
    return {"message_text": text, "mentions_price": bool(implied) if mentions is None else mentions, "implied_price": implied}
