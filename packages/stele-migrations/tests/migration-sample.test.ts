import { expect, it } from "vitest";
import {
  anonymize,
  normalize,
  representative,
  type SampleTable,
} from "../src/migration-sample-data";

const users: SampleTable = {
  key: "_id",
  fields: new Map([
    ["_id", "string"],
    ["email", "string"],
    ["phone", "string"],
    ["password", "string"],
    ["date", "datetime"],
    ["score", "number"],
    ["active", "boolean"],
    ["memo", "string"],
    ["username", "string"],
  ]),
  changed: new Set(["memo"]),
};
const notes: SampleTable = {
  key: "_id",
  fields: new Map([
    ["_id", "string"],
    ["owner", "string"],
  ]),
  changed: new Set(),
};

it("prioritizes changed fields, covering length, null, absence and numeric extremes", () => {
  const candidates = [
    { _id: "0", memo: "usual", score: 10 },
    { _id: "1", memo: "", score: -10 },
    { _id: "2", memo: null, score: 0 },
    { _id: "3", score: 1 },
    { _id: "4", memo: "longest value", score: 100 },
  ];
  expect(representative(users, candidates, 4).map((row) => row._id)).toEqual([
    "4",
    "2",
    "3",
    "1",
  ]);
  expect(
    representative(
      { ...users, changed: new Set(["score"]) },
      candidates,
      2,
    ).map((row) => row.score),
  ).toEqual([100, -10]);
  expect(
    representative({ ...users, required: new Set(["memo"]) }, candidates, 1)[0]
      ?.memo,
  ).toBeNull();
  const duplicates = [...candidates, { _id: "5", memo: "usual", score: 0 }];
  expect(
    representative({ ...users, unique: new Set(["memo"]) }, duplicates, 2).map(
      (row) => row._id,
    ),
  ).toEqual(["0", "5"]);
});

it("masks every supported type before seeding and reuses parent aliases only within a simulation", () => {
  const row = normalize(users, {
    _id: "private-user",
    email: "private@example.org",
    phone: "+33123456789",
    password: "secret!",
    date: new Date("2000-05-04T20:00:00Z"),
    score: 12.5,
    active: 1,
    memo: "personal",
    username: "private-login",
    unexpected: "unmapped",
  });
  const clean = () =>
    anonymize(
      new Map([
        ["users", users],
        ["notes", notes],
      ]),
      new Map([["notes.owner", "users._id"]]),
      new Map([
        [
          "users",
          [
            row,
            {
              ...row,
              _id: "another-user",
              email: "private2@example.org",
              memo: null,
            },
          ],
        ],
        [
          "notes",
          [
            { _id: "n", owner: "private-user" },
            { _id: "p", owner: "private-user" },
          ],
        ],
      ]),
      {
        users: {
          _id: "uuid",
          email: "email",
          phone: "phone",
          password: "redact",
          date: "shift-date",
          username: "username",
        },
      },
    );
  const data = clean();
  const [first, second] = data.get("users")!;
  expect(first).not.toHaveProperty("unexpected");
  for (const [field, value] of Object.entries(row))
    expect(first![field]).not.toBe(value);
  expect(first!._id).toMatch(/^[a-f0-9-]{36}$/);
  expect(first!.email).toMatch(/@example\.invalid$/);
  expect(first!.memo).toHaveLength(8);
  expect(first!.phone).toMatch(/^\d{12}$/);
  expect(first!.username).toMatch(/^user_/);
  expect(first!.date).toMatch(/T20:00:00.000Z$/);
  expect(second!.memo).toBeNull();
  expect(second!.email).not.toBe(first!.email);
  expect(second!.password).toBe(first!.password);
  expect(data.get("notes")!.map((note) => note.owner)).toEqual([
    first!._id,
    first!._id,
  ]);
  expect(clean().get("users")![0]!._id).not.toBe(first!._id);
  expect(row._id).toBe("private-user");
});

it("rejects unsupported sample values and incompatible rules without exposing their contents", () => {
  expect(() =>
    normalize(users, { _id: "x", memo: { sensitive: "private" } }),
  ).toThrow(/^Sampling encountered an unsupported field value\.$/);
  const rows = [normalize(users, { _id: "x", score: 42 })];
  expect(() =>
    anonymize(
      new Map([["users", users]]),
      new Map(),
      new Map([["users", rows]]),
      { users: { score: "email" } },
    ),
  ).toThrow("field type");
});
