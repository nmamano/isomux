// The JSON Schema of an office tool as the office MCP server lists it. Some
// model providers behind OpenCode check a tool's parameters with a narrow
// grammar and refuse the whole request when one tool holds oneOf, anyOf,
// propertyNames, const or an empty {} schema (PR #101). The listing gets a
// simpler schema; each call is still checked against the zod schema, and the
// route checks it again.

type JsonSchema = Record<string, unknown>;

function isSchema(value: unknown): value is JsonSchema {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isEmpty(value: unknown): boolean {
  return isSchema(value) && Object.keys(value).length === 0;
}

function typesOf(schema: JsonSchema): string[] {
  const type = schema.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type))
    return type.filter((t): t is string => typeof t === "string");
  return [];
}

function withType(types: string[]): string | string[] {
  const unique = [...new Set(types)];
  return unique.length === 1 ? unique[0] : unique;
}

function without(schema: JsonSchema, key: string): JsonSchema {
  const copy = { ...schema };
  delete copy[key];
  return copy;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Rewrites bottom-up, so a branch's {} property is gone before its oneOf is
// folded. Returns a copy.
export function providerToolSchema(schema: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "propertyNames") continue;
    if (key === "const") {
      out.enum = [value];
      continue;
    }
    if (key === "properties" && isSchema(value)) {
      const properties: JsonSchema = {};
      for (const [name, property] of Object.entries(value)) {
        if (isEmpty(property)) continue;
        properties[name] = isSchema(property)
          ? providerToolSchema(property)
          : property;
      }
      out.properties = properties;
      continue;
    }
    if (key === "additionalProperties" || key === "items") {
      if (isEmpty(value)) continue;
      out[key] = isSchema(value) ? providerToolSchema(value) : value;
      continue;
    }
    if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
      out[key] = (value as unknown[]).map((branch) =>
        isSchema(branch) ? providerToolSchema(branch) : branch,
      );
      continue;
    }
    out[key] = value;
  }
  // required may name a property that was dropped.
  if (Array.isArray(out.required) && isSchema(out.properties)) {
    const names = out.properties;
    out.required = out.required.filter(
      (name) => typeof name === "string" && name in names,
    );
  }
  return foldOneOf(foldNullable(out));
}

// anyOf [X, {type: null}] -> X with "null" added to its type (and enum).
// Enum branches of one type fold into one enum. Other anyOf shapes stay.
function foldNullable(schema: JsonSchema): JsonSchema {
  const branches = schema.anyOf;
  if (!Array.isArray(branches) || !branches.every(isSchema)) return schema;
  const isNull = (b: JsonSchema) =>
    sameJson(Object.keys(b), ["type"]) && b.type === "null";
  const nullable = branches.some(isNull);
  const rest = branches.filter((b) => !isNull(b));
  let merged: JsonSchema | null = null;
  if (rest.length === 1) merged = { ...rest[0] };
  else if (
    rest.length > 1 &&
    rest.every(
      (b) =>
        Array.isArray(b.enum) &&
        typesOf(b).length === 1 &&
        Object.keys(b).every((k) => k === "type" || k === "enum"),
    ) &&
    new Set(rest.map((b) => typesOf(b)[0])).size === 1
  )
    merged = {
      type: typesOf(rest[0])[0],
      enum: rest.flatMap((b) => b.enum as unknown[]),
    };
  if (!merged) return schema;
  if (nullable) {
    const types = typesOf(merged);
    if (types.length === 0) return schema;
    merged.type = withType([...types, "null"]);
    if (Array.isArray(merged.enum) && !merged.enum.includes(null))
      merged.enum = [...(merged.enum as unknown[]), null];
  }
  return { ...without(schema, "anyOf"), ...merged };
}

// oneOf of objects -> one object with every branch's properties. required
// keeps what every branch requires; additionalProperties is not carried, since
// one branch's closed object would refuse the other branches' fields.
function foldOneOf(schema: JsonSchema): JsonSchema {
  const branches = schema.oneOf;
  if (
    !Array.isArray(branches) ||
    branches.length === 0 ||
    !branches.every((b) => isSchema(b) && b.type === "object")
  )
    return schema;
  const objects = branches as JsonSchema[];
  const byName = new Map<string, JsonSchema[]>();
  for (const branch of objects) {
    const properties = isSchema(branch.properties) ? branch.properties : {};
    for (const [name, property] of Object.entries(properties)) {
      if (!isSchema(property)) continue;
      byName.set(name, [...(byName.get(name) ?? []), property]);
    }
  }
  const properties: JsonSchema = {};
  for (const [name, list] of byName) properties[name] = mergeProperty(list);
  const requiredBy = (b: JsonSchema) =>
    Array.isArray(b.required) ? (b.required as string[]) : [];
  const required = requiredBy(objects[0]).filter((name) =>
    objects.every((b) => requiredBy(b).includes(name)),
  );
  return {
    ...without(schema, "oneOf"),
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

// A property in several branches: equal schemas stay; enums of one type
// merge; otherwise the property keeps only its types.
function mergeProperty(list: JsonSchema[]): JsonSchema {
  const first = list[0];
  if (list.every((p) => sameJson(p, first))) return first;
  const types = [...new Set(list.flatMap(typesOf))];
  if (
    types.length === 1 &&
    list.every((p) => Array.isArray(p.enum) && typesOf(p).length === 1)
  )
    return {
      type: types[0],
      enum: [...new Set(list.flatMap((p) => p.enum as unknown[]))],
    };
  return types.length > 0 ? { type: withType(types) } : first;
}
