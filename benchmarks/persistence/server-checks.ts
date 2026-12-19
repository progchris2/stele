// Opt in only on disposable test databases. Each probe owns uniquely named tables.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ConfigService } from "../../packages/core";
import { MeasuredDatabase } from "./measure";
import {
  Column,
  Entity,
  EntityRepository,
  Relation,
  generateMigration,
} from "../../packages/stele-orm/src";

const results: Record<string, unknown>[] = [];
for (const [dialect, url] of [
  ["postgres", process.env.STELE_TEST_POSTGRES_URL],
  ["mysql", process.env.STELE_TEST_MYSQL_URL],
] as const) {
  if (!url) continue;
  const suffix = randomUUID().replaceAll("-", "");
  class Team extends Entity {
    static readonly table = "teams_" + suffix;
    static readonly columns = { id: Column.string(20).primary() };
    static readonly relations = {
      members: Relation.hasMany(() => Member, "team"),
    };
    declare id: string;
    declare members?: Member[];
  }
  class Member extends Entity {
    static readonly table = "members_" + suffix;
    static readonly columns = {
      id: Column.integer().primary(),
      team: Column.string(20).references(() => Team),
    };
    static readonly relations = {
      parent: Relation.belongsTo(() => Team, "team"),
    };
    declare id: number;
    declare team: string;
    declare parent?: Team | null;
  }
  class Teams extends EntityRepository<Team> {
    readonly entity = Team;
  }
  class Members extends EntityRepository<Member> {
    readonly entity = Member;
  }
  class Counter extends Entity {
    static readonly table = "counts_" + suffix;
    static readonly columns = {
      id: Column.integer().primary(),
      value: Column.integer().default(2147483648),
    };
    declare id: number;
    declare value: number;
  }
  const db = new MeasuredDatabase(new ConfigService({ DATABASE_URL: url }));
  const details: Record<string, unknown> = { dialect };
  const cleanup: string[] = [];
  await db.start();
  try {
    if (db.dialect !== dialect) throw new Error("Unexpected dialect");
    const plan = generateMigration({ dialect, entities: [Team, Member] });
    assert.deepEqual(plan.manual, []);
    const drops = [...plan.down].reverse();
    for (const sql of plan.up) {
      await db.query(sql);
      if (sql.startsWith("CREATE TABLE")) cleanup.unshift(drops.shift()!);
    }
    const teams = new Teams(db);
    const members = new Members(db);
    await teams.create({ id: "Stele" });
    const collation =
      dialect === "mysql"
        ? (await db.query("SELECT @@collation_database AS name")).rows[0]!.name
        : undefined;
    details.collation = collation;
    // Compare keys only if the database considers these values equivalent.
    const key = (await teams.findById("stele")) ? "stele" : "Stele";
    details.childKey = key;
    await members.create({ id: 1, team: key });
    details.sqlMatches = await members.count({ team: "Stele" });
    details.loaded = (await teams.findById("Stele", { with: ["members"] }))
      ?.members?.length;
    details.inverse = (await members.findById(1, { with: ["parent"] }))?.parent
      ?.id;
    assert.equal(details.sqlMatches, 1);
    assert.equal(details.loaded, 1);
    assert.equal(details.inverse, "Stele");
    const seed = Array.from({ length: 99 }, (_, i) => ({ id: "team" + i }));
    await db.table(Team.table).insert(seed);
    await db
      .table(Member.table)
      .insert(seed.map(({ id }, i) => ({ id: i + 2, team: id })));
    const grouped = () => teams.findAll({ with: ["members"] });
    const sample = await grouped();
    assert.equal(sample.length, 100);
    assert(
      sample.every(
        (team) =>
          team.members?.length === 1 &&
          team.members[0]?.team === (team.id === "Stele" ? key : team.id),
      ),
    );
    await db.measure("ORM id", () => teams.findById("Stele"));
    await db.measure("ORM 100", () => teams.findAll());
    await db.measure("ORM with 100", grouped);
    await db.measure("ORM loop 100", async () => {
      const group = await teams.findAll();
      for (const team of group) await teams.load(team, "members");
    });
    details.timings = db.timings;
    assert.throws(
      () => generateMigration({ dialect, entities: [Counter] }),
      /value.*INTEGER/,
    );
    details.integerDefault = "rejected before generating SQL";
  } finally {
    try {
      for (const sql of cleanup) await db.query(sql);
    } finally {
      await db.stop();
    }
  }
  results.push(details);
}
if (!results.length)
  throw new Error(
    "Set STELE_TEST_POSTGRES_URL or STELE_TEST_MYSQL_URL for disposable test databases",
  );
console.log(JSON.stringify(results, null, 2));
