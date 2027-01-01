export interface EventType<T> {
  readonly name: string;
  readonly parse: (raw: unknown) => T;
}

export function event<T>(
  name: string,
  parse: (raw: unknown) => T,
): EventType<T> {
  if (typeof name !== "string" || !name.trim())
    throw new TypeError("Expected an event name");
  return Object.freeze({ name, parse });
}

function assertEventData(
  value: unknown,
  ancestors = new Set<object>(),
  checked = new Set<object>(),
): void {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    Number.isFinite(value)
  )
    return;
  if (typeof value !== "object")
    throw new TypeError("Expected finite JSON event data");
  if (ancestors.has(value)) throw new TypeError("Cyclic event data");
  if (checked.has(value)) return;

  const prototype = Object.getPrototypeOf(value);
  const array = Array.isArray(value);
  if (
    array
      ? prototype !== Array.prototype
      : prototype !== null && prototype !== Object.prototype
  ) {
    throw new TypeError("Expected a plain event object or array");
  }

  ancestors.add(value);
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1)
    throw new TypeError("Expected a dense event array");
  for (const [index, key] of keys.entries()) {
    if (array && key === "length") continue;
    if (typeof key !== "string" || (array && key !== String(index))) {
      throw new TypeError("Unexpected event property");
    }
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !("value" in field))
      throw new TypeError("Expected enumerable event data properties");
    assertEventData(field.value, ancestors, checked);
  }
  ancestors.delete(value);
  checked.add(value);
}

function copyEventData<T>(value: T): T {
  // Check descriptors before structuredClone can invoke getters or erase class prototypes.
  assertEventData(value);
  const copy = structuredClone(value);
  // Cloning restores intrinsic prototypes, even for disguised shared buffers and collections.
  assertEventData(copy);
  return copy;
}

/** Parse once and detach the result before delivery or storage in a pending batch. */
export function snapshotEvent<T>(type: EventType<T>, value: T): T {
  return copyEventData(type.parse(copyEventData(value)));
}
