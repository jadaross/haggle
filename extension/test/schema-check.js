/**
 * Minimal JSON Schema check for docs/schemas/*.json (the subset Pydantic emits
 * for Item/Buyer/Msg): type, const, anyOf, required, additionalProperties:false,
 * min/maxLength, pattern, minimum/maximum/exclusiveMinimum, maxItems, items.
 * Returns a list of error strings (empty = valid).
 */
import { readFileSync } from "node:fs";

export function loadSchema(name) {
  return JSON.parse(readFileSync(new URL(`../../docs/schemas/${name}.json`, import.meta.url), "utf8"));
}

function typeOk(type, v) {
  switch (type) {
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return Number.isInteger(v);
    case "boolean": return typeof v === "boolean";
    case "null": return v === null;
    case "array": return Array.isArray(v);
    case "object": return v !== null && typeof v === "object" && !Array.isArray(v);
    default: return false;
  }
}

export function check(schema, v, path = "$") {
  const errs = [];
  if (schema.anyOf) {
    if (!schema.anyOf.some((s) => check(s, v, path).length === 0)) errs.push(`${path}: matches no anyOf branch (${JSON.stringify(v)})`);
    return errs;
  }
  if ("const" in schema && v !== schema.const) errs.push(`${path}: expected const ${schema.const}`);
  if (schema.type && !typeOk(schema.type, v)) return [`${path}: expected ${schema.type}, got ${JSON.stringify(v)}`];
  if (typeof v === "string") {
    if (schema.minLength != null && v.length < schema.minLength) errs.push(`${path}: too short`);
    if (schema.maxLength != null && v.length > schema.maxLength) errs.push(`${path}: too long`);
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) errs.push(`${path}: fails pattern ${schema.pattern}`);
  }
  if (typeof v === "number") {
    if (schema.minimum != null && v < schema.minimum) errs.push(`${path}: < minimum`);
    if (schema.maximum != null && v > schema.maximum) errs.push(`${path}: > maximum`);
    if (schema.exclusiveMinimum != null && v <= schema.exclusiveMinimum) errs.push(`${path}: <= exclusiveMinimum`);
  }
  if (Array.isArray(v)) {
    if (schema.maxItems != null && v.length > schema.maxItems) errs.push(`${path}: too many items`);
    if (schema.items) v.forEach((x, i) => errs.push(...check(schema.items, x, `${path}[${i}]`)));
  }
  if (schema.type === "object") {
    for (const k of schema.required || []) if (!(k in v)) errs.push(`${path}.${k}: required`);
    const props = schema.properties || {};
    for (const [k, x] of Object.entries(v)) {
      if (props[k]) errs.push(...check(props[k], x, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}.${k}: unknown field`);
    }
  }
  return errs;
}
