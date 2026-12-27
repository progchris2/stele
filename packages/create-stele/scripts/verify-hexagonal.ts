// Called by verify-persistence.sh with fresh databases reserved for this project.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scaffold } from "../src/scaffold";
import { verifyDistributedSchedule } from "./verify-distributed-schedule";
import { packTooling } from "../../core/scripts/tooling-archives";

const [postgres, mysql, mongo] = process.argv.slice(2);
if (!postgres || !mysql || !mongo)
  throw new Error("Expected three disposable test databases");

const root = await mkdtemp(join(tmpdir(), "stele-hexagonal-"));
try {
  const cwd = join(root, "users");
  await scaffold(
    {
      projectName: "users",
      template: "hexagonal",
      extensions: ["database", "orm", "mongodb"],
      pkgManager: "bun",
      install: false,
      onStep: () => {},
    },
    { cwd: root },
  );
  // Test local packages together even before their releases reach npm.
  const path = join(cwd, "package.json");
  const pkg = await Bun.file(path).json();
  for (const name of Object.keys(pkg.dependencies)) {
    const folder = name === "stele-core" ? "core" : name;
    // A file: directory gives Bun symlinked sources. In that case the binary
    // and the interruption probe can load different Project prototypes.
    const archive = join(root, name + ".tgz");
    execFileSync(process.execPath, ["pm", "pack", "--filename", archive, "--ignore-scripts", "--quiet"], {
      cwd: resolve(import.meta.dir, "../..", folder),
    });
    pkg.dependencies[name] = "file:" + archive;
  }
  pkg.overrides = {
    ...packTooling(root),
    "stele-core": pkg.dependencies["stele-core"],
    "stele-database": pkg.dependencies["stele-database"],
  };
  await writeFile(path, JSON.stringify(pkg));
  execFileSync(process.execPath, ["install", "--ignore-scripts"], {
    cwd,
    stdio: "inherit",
  });
  execFileSync(
    process.execPath,
    [
      "run",
      "stele",
      "res",
      "Product",
      "--fields",
      "name:string,price:number,active:boolean",
      "--register",
      "--all-dialects",
    ],
    { cwd, stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    [
      "run",
      "stele",
      "res",
      "Article",
      "--persistence",
      "database",
      "--register",
      "--all-dialects",
    ],
    { cwd, stdio: "inherit" },
  );
  execFileSync(process.execPath, ["run", "typecheck"], {
    cwd,
    stdio: "inherit",
  });
  // Apply the generated files only to the disposable catalogs from the shell script.
  const mongoOptions = {
    cwd,
    env: { ...process.env, MONGODB_URL: mongo },
    timeout: 60000,
  };
  function migrate(database: string, command: string, expected?: string) {
    const result = spawnSync(
      process.execPath,
      ["run", "stele", ...command.split(" ")],
      {
        cwd,
        env: { ...mongoOptions.env, DATABASE_URL: database },
        encoding: "utf8",
        timeout: command.includes("--simulate") ? 240000 : 60000,
      },
    );
    if (
      expected
        ? result.status !== 1 || !result.stderr.includes(expected)
        : result.status !== 0
    )
      throw new Error(command + " failed: " + result.stderr);
    console.log(result.stdout.trim());
    return result.stdout;
  }
  migrate(postgres, "migration:up --all --dry-run");
  migrate(postgres, "migration:up --all");
  for (let i = 0; i < 2; i++)
    execFileSync(
      process.execPath,
      ["run", "migrations/mongodb/create_products.ts"],
      {
        ...mongoOptions,
        stdio: "inherit",
      },
    );
  execFileSync(
    process.execPath,
    [
      "-e",
      `
    import { MongoAdapter } from "stele-mongodb";
    const client = MongoAdapter.connect(process.env.MONGODB_URL);
    try {
      const products = client.db().collection("products");
      try {
        await products.insertOne({ _id: crypto.randomUUID(), name: "test", active: true, price: "wrong" });
        throw new Error("Missing MongoDB price validation");
      } catch (error) {
        if (error.code !== 121) throw error;
      }
    } finally { await client.close(); }
  `,
    ],
    { ...mongoOptions, stdio: "inherit" },
  );
  for (const name of ["Article", "Product"]) {
    const file = join(cwd, "src/domain/entities/" + name + ".ts");
    const source = await Bun.file(file).text();
    await writeFile(
      file,
      source.replace("name: string;", "name: string; stock?:number;"),
    );
  }
  const entity = join(
    cwd,
    "src/infrastructure/persistence/entities/ProductEntity.ts",
  );
  await writeFile(
    entity,
    (await Bun.file(entity).text()).replace(
      "name: Column.string(),",
      "name: Column.string(), stock: Column.float().nullable(),",
    ),
  );
  migrate(postgres, "migration:generate --all --all-dialects");
  if (
    !migrate(postgres, "migration:generate --all --all-dialects").includes(
      "No changes",
    )
  )
    throw new Error("Repeated generation created a migration");
  // Review a manual SQL rename, a validator change and an ORM index before
  // applying any of them to the two disposable applications.
  for (const name of ["Article", "Product"]) {
    const file = join(cwd, "src/domain/entities/" + name + ".ts");
    await writeFile(
      file,
      (await Bun.file(file).text()).replace(
        "stock?:number",
        "quantity?:number",
      ),
    );
  }
  await writeFile(
    entity,
    (await Bun.file(entity).text()).replace(
      "stock: Column.float().nullable()",
      "stock: Column.float().nullable().index()",
    ),
  );
  migrate(postgres, "migration:generate adjust --all --all-dialects");
  migrate(postgres, "migration:up --all --dry-run", "review");
  for (const dialect of ["sqlite", "postgres", "mysql"]) {
    const file = join(
      cwd,
      "migrations",
      dialect,
      "versions/000003_adjust.json",
    );
    const plan = await Bun.file(file).json();
    const quote = dialect === "mysql" ? "`" : '"';
    plan.up.sql = [
      'ALTER TABLE "articles" RENAME COLUMN "stock" TO "quantity";'.replaceAll(
        '"',
        quote,
      ),
    ];
    plan.down.sql = [
      'ALTER TABLE "articles" RENAME COLUMN "quantity" TO "stock";'.replaceAll(
        '"',
        quote,
      ),
    ];
    await writeFile(file, JSON.stringify(plan));
  }
  // A populated optional field is incompatible with the new MongoDB validator.
  migrate(
    postgres,
    "migration:review 000003_adjust --persistence mongodb --simulate",
    "Existing documents",
  );
  const configFile = join(cwd, "stele.config.ts");
  const config = await Bun.file(configFile).text();
  await writeFile(
    join(cwd, "fixtures.json"),
    JSON.stringify({
      "mongodb.products": [{ _id: "a", name: "test", active: true, price: 1 }],
    }),
  );
  await writeFile(
    configFile,
    config.replace(
      "export default {",
      'export default {simulation:{fixtures:"fixtures.json"},',
    ),
  );
  const direct = migrate(
    postgres,
    "migration:review 000003_adjust --simulate --approve --all --all-dialects",
  );
  if ((direct.match(/Simulation passed/g) ?? []).length !== 4)
    throw new Error("Missing simulated resources");
  const servers = {
    postgres: postgres.replace("/stele_users", "/postgres"),
    mysql: mysql
      .replace("stele:stele_test@", "root:stele_root@")
      .replace("/stele_users", "/mysql"),
    mongodb: mongo.replace("/stele_users", "/admin"),
  };
  await writeFile(
    configFile,
    config.replace(
      "export default {",
      "export default {simulation:" +
        JSON.stringify({ servers, fixtures: "fixtures.json", required: true }) +
        ",",
    ),
  );
  const fixturesPath = join(cwd, "fixtures.json");
  const goodFixtures = await Bun.file(fixturesPath).text();
  await writeFile(
    fixturesPath,
    JSON.stringify({ "orm.products": [{ id: "invalid" }] }),
  );
  migrate(
    postgres,
    "migration:review 000004_adjust --approve --persistence orm",
    "fixture insertion",
  );
  migrate(
    mysql,
    "migration:review 000004_adjust --approve --persistence orm",
    "fixture insertion",
  );
  migrate(
    postgres,
    "migration:review 000003_adjust --simulate --persistence mongodb",
    "Existing documents",
  );
  await writeFile(fixturesPath, goodFixtures);
  const orm = migrate(
    postgres,
    "migration:review 000004_adjust --approve --persistence orm --all-dialects",
  );
  if ((orm.match(/Simulation passed/g) ?? []).length !== 3)
    throw new Error("Missing required ORM simulations");
  migrate(
    postgres,
    "migration:review 000003_adjust --simulate --persistence mongodb",
  );
  for (const url of [postgres, mysql]) {
    migrate(url, "migration:up --all");
    const state = migrate(url, "migration:status --all");
    for (const version of [
      "000002_create_products",
      "000001_create_articles",
      "000001_create_products",
      "000002_update_articles",
      "000002_update_products",
      "000003_update_products",
      "000004_adjust",
    ]) {
      if (!state.includes("applied  " + version))
        throw new Error("Missing " + version);
    }
    if ((state.match(/applied  000003_adjust/g) ?? []).length !== 2)
      throw new Error("Missing reviewed resource migrations");
    for (const driver of ["orm", "database", "mongodb"])
      migrate(url, "migration:down --yes --persistence " + driver);
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      import { SQL } from "bun";
      import { MongoAdapter } from "stele-mongodb";
      const db=new SQL(process.env.DATABASE_URL);
      const client=MongoAdapter.connect(process.env.MONGODB_URL);
      try {
        await db.unsafe("SELECT stock FROM articles");
        await db.unsafe("SELECT stock FROM products");
        await db.unsafe("INSERT INTO articles (id,name,stock) VALUES ('sample','private-article',NULL)");
        await db.unsafe("INSERT INTO products (id,name,price,active,stock) VALUES ('sample','private-product',9.5,true,0)");
        await client.db().collection("products").insertOne({_id:"new",name:"test",active:true,price:1,stock:5});
      } finally {await db.close();await client.close();}
    `,
      ],
      { cwd, env: { ...mongoOptions.env, DATABASE_URL: url } },
    );
    // The last MongoDB validator rejects the populated stock field. Both
    // SQL runs must finish, even if the MongoDB check fails first.
    migrate(
      url,
      "migration:review --simulate --sample 1 --sample-from-app --report --all --update-baseline --yes --force --reason invalid_sample",
      "2 passed · 1 failed",
    );
    if (
      await Bun.file(
        join(cwd, ".stele/baselines/migrations/current.json"),
      ).exists()
    )
      throw new Error("A partial failure created a baseline");
    const latest = join(cwd, ".stele/reports/migrations/latest");
    const json = await Bun.file(join(latest, "report.json")).text();
    const html = await Bun.file(join(latest, "report.html")).text();
    if (/private-|stele_users|stele_test|:\/\//.test(json + html))
      throw new Error("Unexpected data in report");
    const report = JSON.parse(json);
    if (
      report.engines.length !== 2 ||
      report.summary.sampled !== 3 ||
      report.status !== "failed"
    )
      throw new Error("Missing consolidated results");
    for (const run of report.simulations) {
      if (run.cleanup[0]?.status !== "passed")
        throw new Error("Missing cleanup result");
      if (run.driver === "mongodb") {
        if (
          run.status !== "failed" ||
          !run.changes.some(
            (c: { name: string }) => c.name === "products.stock",
          )
        )
          throw new Error("Missing validator change in report");
      } else if (
        run.status !== "passed" ||
        run.sampled !== 1 ||
        run.engine !== (url === mysql ? "mysql" : "postgres")
      )
        throw new Error("Missing masked SQL sample");
    }
    // A previous MongoDB failure still fails this command independently
    // of the comparison policy. The SQL histories must not be conflated.
    migrate(
      url,
      "migration:review --simulate --sample 1 --sample-from-app --report --all --compare",
      "2 passed · 1 failed",
    );
    const compared = await Bun.file(join(latest, "report.json")).json();
    if (
      compared.status !== "failed" ||
      compared.comparison?.baseline.id !== report.id ||
      compared.comparison.summary.matched !== 3 ||
      compared.comparison.entries.some(
        (entry: { driver: string; durationChangePercent: number | null }) =>
          (entry.driver === "mongodb") !==
          (entry.durationChangePercent === null),
      )
    )
      throw new Error("Missing per-driver comparison");
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      import { SQL } from "bun";
      const db=new SQL(process.env.DATABASE_URL);
      try {
        for (const table of ["articles","products"]) {
          const [original] = await db.unsafe("SELECT name FROM "+table+" WHERE id='sample'");
          if (!original?.name.startsWith("private-")) throw new Error("Sample changed the source");
          await db.unsafe("DELETE FROM "+table+" WHERE id='sample'");
        }
      } finally {await db.close();}
      `,
      ],
      { cwd, env: { ...process.env, DATABASE_URL: url } },
    );
    migrate(
      url,
      "migration:down --persistence mongodb --yes",
      "Existing documents",
    );
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      import { MongoAdapter } from "stele-mongodb";
      const client=MongoAdapter.connect(process.env.MONGODB_URL);
      try {await client.db().collection("products").deleteOne({_id:"new"});}
      finally {await client.close();}
    `,
      ],
      mongoOptions,
    );
    execFileSync(
      process.execPath,
      [
        "test",
        "tests/persistence.test.ts",
        "tests/product.test.ts",
        "tests/article.test.ts",
      ],
      {
        cwd,
        stdio: "inherit",
        env: {
          ...process.env,
          STELE_TEST_DATABASE_URL: url,
          STELE_TEST_MONGODB_URL: mongo,
        },
        timeout: 60_000,
      },
    );
    for (const driver of ["orm", "database", "mongodb"])
      migrate(url, "migration:down --yes --persistence " + driver);
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      import { SQL } from "bun";
      const db=new SQL(process.env.DATABASE_URL);
      try { await db.unsafe("INSERT INTO articles (id, name) VALUES ('test', 'test')"); }
      finally {await db.close();}
    `,
      ],
      { cwd, env: { ...process.env, DATABASE_URL: url } },
    );
    migrate(
      url,
      "migration:down --persistence database --yes",
      "--allow-data-loss",
    );
    migrate(
      url,
      "migration:down --persistence database --yes --allow-data-loss",
    );
    migrate(url, "migration:down --persistence orm --yes");
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      import {MongoAdapter} from "stele-mongodb";
      const client=MongoAdapter.connect(process.env.MONGODB_URL);
      try { await client.db().collection("products").insertOne({_id:"one",name:"test",active:true,price:1}); }
      finally {await client.close();}
    `,
      ],
      mongoOptions,
    );
    migrate(
      url,
      "migration:down --persistence mongodb --yes",
      "--allow-data-loss",
    );
    migrate(
      url,
      "migration:down --persistence mongodb --yes --allow-data-loss",
    );
    const after = migrate(url, "migration:status --all");
    if ((after.match(/pending  /g) ?? []).length !== 9)
      throw new Error("Rollback failed");
  }
  // The SQL simulators must inspect actual foreign keys and seed parents
  // before children even when the child comes first in the snapshot.
  migrate(postgres, "res Book --register --no-migration --persistence orm");
  const book = join(
    cwd,
    "src/infrastructure/persistence/entities/BookEntity.ts",
  );
  await writeFile(
    book,
    'import { UserEntity } from "./UserEntity";\n' +
      (await Bun.file(book).text()).replace(
        "name: Column.string(),",
        "name: Column.string(), owner: Column.string(36).references(()=>UserEntity),",
      ),
  );
  migrate(
    postgres,
    "migration:generate books --persistence orm --all-dialects",
  );
  await writeFile(
    book,
    (await Bun.file(book).text()).replace(
      "name: Column.string(),",
      "name: Column.string().index(),",
    ),
  );
  migrate(
    postgres,
    "migration:generate book_index --persistence orm --all-dialects",
  );
  const linked = migrate(
    postgres,
    "migration:review 000006_book_index --simulate --persistence orm --all-dialects --report --update-baseline --yes",
  );
  if ((linked.match(/6 fixture rows/g) ?? []).length !== 3)
    throw new Error("Missing related ORM fixtures");

  migrate(
    postgres,
    "res Note --fields product:string --register --persistence mongodb",
  );
  const note = join(cwd, "src/domain/entities/Note.ts");
  await writeFile(
    note,
    (await Bun.file(note).text()).replace(
      "product: string;",
      "product: string; caption?: string;",
    ),
  );
  migrate(postgres, "migration:generate caption --persistence mongodb");
  await writeFile(
    configFile,
    config.replace(
      "export default {",
      "export default {simulation:" +
        JSON.stringify({
          servers,
          sampling: { references: { "notes.product": "products._id" } },
        }) +
        ",",
    ),
  );
  execFileSync(
    process.execPath,
    [
      "-e",
      `
    import {MongoAdapter} from "stele-mongodb";
    const client=MongoAdapter.connect(process.env.MONGODB_URL);
    try {
      const db=client.db();
      await db.collection("products").insertOne({_id:"private-id",name:"private-name",active:true,price:1});
      await db.collection("notes").insertMany([{_id:"a",product:"private-id"},{_id:"b",product:"private-id"}]);
    } finally {await client.close();}
  `,
    ],
    mongoOptions,
  );
  const sampled = migrate(
    postgres,
    "migration:review --simulate --sample 2 --sample-from-app --persistence mongodb --report --update-baseline --yes",
  );
  if (
    !sampled.includes("2 sampled · 1 related") ||
    sampled.includes("private-")
  )
    throw new Error("Missing related MongoDB sample");
  const report = await Bun.file(
    join(cwd, ".stele/reports/migrations/latest/report.json"),
  ).json();
  const link = report.simulations[0].relationships[0];
  const active = await Bun.file(
    join(cwd, ".stele/baselines/migrations/current.json"),
  ).text();
  const baseline = JSON.parse(active);
  if (
    /private-|stele_users|stele_test|:\/\//.test(active) ||
    baseline.decision.retained !== 3 ||
    baseline.simulations.length !== 4 ||
    !["sqlite", "postgres", "mysql"].every((engine) =>
      baseline.simulations.some(
        (run: { driver: string; engine: string; sampling: unknown }) =>
          run.driver === "orm" &&
          run.engine === engine &&
          run.sampling === null,
      ),
    ) ||
    baseline.simulations[3].sourceReportId !== report.id ||
    baseline.simulations[3].sampling.limit !== 2
  )
    throw new Error("Invalid consolidated ORM and MongoDB baseline");
  if (
    link.from !== "notes.product" ||
    link.to !== "products._id" ||
    link.links !== 2 ||
    link.parents !== 1
  )
    throw new Error("Missing MongoDB links in report");
  migrate(
    postgres,
    "migration:review --simulate --sample 1 --sample-from-app --persistence mongodb --report --compare",
  );
  const compared = await Bun.file(
    join(cwd, ".stele/reports/migrations/latest/report.json"),
  ).json();
  if (
    compared.comparison.baseline.id !== baseline.id ||
    compared.comparison.summary.missing !== 0 ||
    compared.comparison.entries[0].durationChangePercent !== null ||
    !compared.comparison.findings.some(
      (f: { rule: string }) => f.rule === "volume",
    )
  )
    throw new Error("MongoDB volumes should suppress timing comparisons");

  // Restore one driver at a time from the same snapshot. The new simulation
  // uses a different MongoDB sample size from the archived one.
  const activeFile = join(cwd, ".stele/baselines/migrations/current.json");
  const review = "migration:review --simulate --report --yes --persistence ";
  const sqlReview = review + "orm --all-dialects";
  const mongoReview = review + "mongodb --sample 1 --sample-from-app";
  const restore = " --restore-baseline " + baseline.id;
  migrate(postgres, sqlReview + " --update-baseline");
  migrate(postgres, mongoReview + " --update-baseline");
  const changed = await Bun.file(activeFile).json();
  migrate(postgres, sqlReview + restore);
  const sqlRestored = await Bun.file(activeFile).json();
  if (
    sqlRestored.decision.retained !== 1 ||
    sqlRestored.decision.comparison.summary.matched !== 3 ||
    JSON.stringify(sqlRestored.simulations.slice(0, 3)) !==
      JSON.stringify(baseline.simulations.slice(0, 3)) ||
    sqlRestored.simulations[3].sourceReportId !== changed.id
  )
    throw new Error("The ORM restore did not isolate the three SQL dialects");
  migrate(postgres, mongoReview + restore);
  const mongoRestored = await Bun.file(activeFile).json();
  if (
    mongoRestored.decision.retained !== 3 ||
    mongoRestored.decision.previousId !== sqlRestored.id ||
    JSON.stringify(mongoRestored.simulations) !==
      JSON.stringify(baseline.simulations)
  )
    throw new Error(
      "MongoDB restore lost archived sampling settings or changed ORM measurements",
    );
  const list =
    "migration:review --list-baselines --json --limit 1 --persistence ";
  const mongoPage = JSON.parse(migrate(postgres, list + "mongodb"));
  const sqlPage = JSON.parse(migrate(postgres, list + "orm --all-dialects"));
  const mysqlPage = JSON.parse(migrate(mysql, list + "orm"));
  if (
    mongoPage.activeId !== mongoRestored.id ||
    mongoPage.entries[0].targets.length !== 1 ||
    mongoPage.entries[0].targets[0].engine !== "mongodb" ||
    sqlPage.entries[0].targets.length !== 3 ||
    sqlPage.entries[0].compatibility !== "compatible" ||
    mysqlPage.entries[0].targets.length !== 1 ||
    mysqlPage.entries[0].targets[0].engine !== "mysql" ||
    /private-|stele_users|stele_test|:\/\//.test(
      JSON.stringify([mongoPage, sqlPage, mysqlPage]),
    )
  )
    throw new Error(
      "Unexpected persistence filters or sensitive data in baseline history",
    );
  const baselineDir = join(cwd, ".stele/baselines/migrations");
  const archived = join(baselineDir, "history", changed.id + ".json");
  changed.decision.updatedAt = new Date(
    Date.now() - 120 * 86400000,
  ).toISOString();
  const old = JSON.stringify(changed);
  await writeFile(archived, old);
  const prune = "migration:review --prune-baselines --yes --keep 1";
  migrate(postgres, prune + " --persistence mongodb");
  migrate(postgres, prune + " --all");
  if ((await Bun.file(archived).text()) !== old)
    throw new Error(
      "Pruning affected SQL dialects outside the requested scope",
    );
  migrate(postgres, prune + " --all --all-dialects");
  if (
    (await Bun.file(archived).exists()) ||
    (await Bun.file(
      join(baselineDir, "trash", changed.id + ".json"),
    ).text()) !== old ||
    (await Bun.file(activeFile).json()).id !== mongoRestored.id
  )
    throw new Error("Unexpected cleanup of mixed SQL and MongoDB snapshots");
  const mongoTrash = JSON.parse(migrate(postgres, list + "mongodb --trash"));
  const mysqlTrash = JSON.parse(migrate(mysql, list + "orm --trash"));
  const sqlTrash = JSON.parse(
    migrate(postgres, list + "orm --trash --all-dialects"),
  );
  const allTrash = JSON.parse(
    migrate(
      postgres,
      "migration:review --list-baselines --trash --all --all-dialects --json",
    ),
  );
  if (
    [mongoTrash, mysqlTrash, sqlTrash, allTrash].some(
      (page) =>
        page.total !== 1 ||
        page.entries[0].id !== changed.id ||
        page.entries[0].integrity !== "verified" ||
        page.entries[0].purgeEligible ||
        /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(page)),
    ) ||
    mongoTrash.entries[0].targets.length !== 1 ||
    mongoTrash.entries[0].targets[0].engine !== "mongodb" ||
    mongoTrash.entries[0].purgeReason !== "outOfScope" ||
    !mongoTrash.entries[0].restoreCommand?.endsWith("--persistence mongodb") ||
    mysqlTrash.entries[0].targets.length !== 1 ||
    mysqlTrash.entries[0].targets[0].engine !== "mysql" ||
    sqlTrash.entries[0].targets.length !== 3 ||
    !sqlTrash.entries[0].restoreCommand?.endsWith(
      "--persistence orm --all-dialects",
    ) ||
    allTrash.entries[0].targets.length !== 4 ||
    allTrash.entries[0].purgeReason !== "retention" ||
    (await Bun.file(
      join(baselineDir, "trash", changed.id + ".json"),
    ).text()) !== old
  )
    throw new Error(
      "Unexpected trash filters, retention or restore scope for mixed SQL and MongoDB snapshots",
    );
  const empty =
    "migration:review --empty-trash --force --reason cleanup --yes --json ";
  const mixed = join(baselineDir, "trash", changed.id + ".json");
  const receipt = join(baselineDir, "trash", changed.id + ".receipt.json");
  const activeContents = await Bun.file(activeFile).text();
  const recover =
    "migration:review --restore-trash --all-matching --yes --json ";
  for (const scope of [
    "--persistence mongodb",
    "--persistence orm --all-dialects",
    "--all",
    "--all --all-dialects " + changed.simulations[0].version,
  ]) {
    const partial = JSON.parse(migrate(mysql, recover + scope));
    if (
      partial.status !== "unchanged" ||
      partial.entries[0].reason !== "outOfScope" ||
      (await Bun.file(mixed).text()) !== old ||
      (await Bun.file(archived).exists())
    )
      throw new Error("A partial restore moved a mixed archive");
  }
  const recovered = JSON.parse(
    migrate(postgres, recover + "--all --all-dialects"),
  );
  if (
    recovered.summary.restored !== 1 ||
    recovered.entries[0].targets.length !== 4 ||
    (await Bun.file(mixed).exists()) ||
    (await Bun.file(receipt).exists()) ||
    (await Bun.file(archived).text()) !== old ||
    (await Bun.file(activeFile).text()) !== activeContents ||
    (await Bun.file(join(cwd, recovered.journal)).json()).operation !==
      "restore-trash" ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(recovered))
  )
    throw new Error(
      "Unexpected mixed archive restoration, active baseline change or sensitive output",
    );
  const operations =
    "migration:review --list-restorations --archive-id " +
    changed.id +
    " --verify --json ";
  const restoredFor = (scope: string) =>
    JSON.parse(migrate(mysql, operations + scope));
  const mongoRestorations = restoredFor("--persistence mongodb");
  const mysqlRestorations = restoredFor("--persistence orm");
  const sqlRestorations = restoredFor("--persistence orm --all-dialects");
  const allRestorations = restoredFor("--all --all-dialects");
  if (
    [
      mongoRestorations,
      mysqlRestorations,
      sqlRestorations,
      allRestorations,
    ].some(
      (page) =>
        page.total !== 1 ||
        page.summary.restored !== 1 ||
        page.summary.bytes !== Buffer.byteLength(old) ||
        page.entries[0].archives[0].status !== "available" ||
        /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(page)),
    ) ||
    mongoRestorations.entries[0].archives[0].targets.length !== 1 ||
    !mongoRestorations.entries[0].archives[0].targets[0].startsWith(
      "mongodb/mongodb/",
    ) ||
    mysqlRestorations.entries[0].archives[0].targets.length !== 1 ||
    !mysqlRestorations.entries[0].archives[0].targets[0].startsWith(
      "orm/mysql/",
    ) ||
    sqlRestorations.entries[0].archives[0].targets.length !== 3 ||
    allRestorations.entries[0].archives[0].targets.length !== 4 ||
    restoredFor(
      "--all --all-dialects " + changed.simulations[0].version,
    ).entries[0].archives[0].targets.some(
      (t: string) => !t.endsWith("/" + changed.simulations[0].version),
    ) ||
    restoredFor("--persistence database").total !== 0
  )
    throw new Error(
      "Unexpected restoration scope or duplicate volume in restoration history",
    );
  // Return the unchanged snapshot to trash for the purge checks.
  migrate(postgres, prune + " --all --all-dialects");
  if (
    restoredFor("--persistence mongodb").entries[0].archives[0].status !==
    "trashed"
  )
    throw new Error("Restored archive did not change status after pruning");
  // Restore the same mixed file twice, then age only the first operation.
  const second = JSON.parse(
    migrate(postgres, recover + "--all --all-dialects"),
  );
  const firstPath = join(cwd, recovered.journal);
  const firstLog = await Bun.file(firstPath).json();
  firstLog.confirmedAt = new Date(Date.now() - 120 * 86400000).toISOString();
  const firstBytes = JSON.stringify(firstLog);
  await writeFile(firstPath, firstBytes);
  const pruneLogs =
    "migration:review --prune-restorations --keep 1 --json --yes ";
  for (const scope of [
    "--persistence mongodb",
    "--persistence orm --all-dialects",
    "--all",
    "--all --all-dialects " + changed.simulations[0].version,
  ]) {
    const partial = JSON.parse(migrate(mysql, pruneLogs + scope));
    if (
      partial.summary.protectedBy.outOfScope !== 2 ||
      partial.status !== "unchanged" ||
      (await Bun.file(firstPath).text()) !== firstBytes
    )
      throw new Error(
        "A partial selection affected a mixed restoration journal",
      );
  }
  const cleaned = JSON.parse(
    migrate(postgres, pruneLogs + "--all --all-dialects"),
  );
  const discarded = join(
    baselineDir,
    "restoration-trash",
    firstLog.id + ".json",
  );
  if (
    cleaned.summary.trash !== 1 ||
    cleaned.summary.purge !== 0 ||
    cleaned.status !== "completed" ||
    (await Bun.file(firstPath).exists()) ||
    (await Bun.file(discarded).text()) !== firstBytes ||
    !(await Bun.file(join(cwd, second.journal)).exists()) ||
    (await Bun.file(join(cwd, cleaned.journal)).json()).operation !==
      "prune-restorations" ||
    (await Bun.file(activeFile).text()) !== activeContents ||
    (await Bun.file(archived).text()) !== old ||
    restoredFor("--all --all-dialects").total !== 1 ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(cleaned))
  )
    throw new Error(
      "Unexpected restoration journal cleanup or sensitive output",
    );
  migrate(postgres, prune + " --all --all-dialects");
  const protectedPage = JSON.parse(
    migrate(postgres, empty + "--all --all-dialects"),
  );
  if (
    protectedPage.summary.protectedBy.retention !== 1 ||
    protectedPage.summary.purge !== 0
  )
    throw new Error("A grace period override bypassed configured retention");
  const journalReceipt = discarded.replace(/\.json$/, ".receipt.json");
  const journalMeta = await Bun.file(journalReceipt).json();
  journalMeta.movedAt = new Date(Date.now() - 31 * 86400000).toISOString();
  await writeFile(journalReceipt, JSON.stringify(journalMeta));
  const journalsFor = (scope: string) =>
    JSON.parse(migrate(mysql, operations + "--trash " + scope));
  if (
    journalsFor("--all --all-dialects").entries[0].purgeReason !== "retention"
  )
    throw new Error("Journal trash ignored the current retention policy");
  await writeFile(
    configFile,
    config.replace(
      "export default {",
      "export default {simulation:{comparison:{retention:{keep:1},restorationRetention:{keep:1},auditRetention:{keep:1}}},",
    ),
  );
  for (const [scope, count] of [
    ["--persistence mongodb", 1],
    ["--persistence orm", 1],
    ["--persistence orm --all-dialects", 3],
  ] as const) {
    const page = journalsFor(scope);
    const entry = page.entries[0];
    if (
      page.total !== 1 ||
      entry.id !== firstLog.id ||
      entry.purgeReason !== "outOfScope" ||
      entry.remainingDays !== 0 ||
      entry.purgeEligible ||
      entry.archives[0].targets.length !== count ||
      entry.archives[0].status !== "trashed" ||
      page.summary.archiveBytes !== Buffer.byteLength(old) ||
      /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(page))
    )
      throw new Error(
        "Unexpected scope or archive verification for a mixed journal",
      );
  }
  if (
    journalsFor("--persistence database").total !== 0 ||
    journalsFor("--all --all-dialects " + changed.simulations[0].version)
      .entries[0].purgeReason !== "outOfScope" ||
    journalsFor("--all --all-dialects --trashed-since 30d").total !== 0
  )
    throw new Error("Unexpected journal trash filter results");
  for (const scope of [
    "--persistence mongodb",
    "--persistence orm --all-dialects",
    "--all",
  ]) {
    const partial = JSON.parse(migrate(mysql, empty + scope));
    if (
      partial.summary.protectedBy.outOfScope !== 1 ||
      partial.status !== "unchanged" ||
      (await Bun.file(mixed).text()) !== old
    )
      throw new Error("A partial selection affected a mixed trash archive");
  }
  const purged = JSON.parse(migrate(postgres, empty + "--all --all-dialects"));
  if (
    purged.status !== "completed" ||
    purged.summary.purge !== 1 ||
    purged.summary.trash !== 0 ||
    purged.summary.purgeBytes !== allTrash.summary.bytes ||
    (await Bun.file(mixed).exists()) ||
    (await Bun.file(receipt).exists()) ||
    (await Bun.file(activeFile).json()).id !== mongoRestored.id ||
    (await Bun.file(join(cwd, purged.journal)).json()).operation !==
      "empty-trash" ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(purged))
  )
    throw new Error(
      "Unexpected mixed trash deletion, audit log or sensitive output",
    );
  if (
    restoredFor("--all --all-dialects").entries[0].archives[0].status !==
    "missing"
  )
    throw new Error("Purged archive disappeared from restoration history");
  const journalPage = journalsFor("--all --all-dialects");
  const journalPreview = JSON.parse(
    migrate(
      mysql,
      "migration:review --prune-restorations --all --all-dialects --dry-run --json",
    ),
  );
  if (
    journalPage.summary.purgeEligible !== 1 ||
    journalPage.entries[0].archives[0].targets.length !== 4 ||
    journalPage.entries[0].archives[0].status !== "missing" ||
    journalPage.summary.bytes !== journalPreview.summary.purgeBytes ||
    (await Bun.file(journalReceipt).text()) !== JSON.stringify(journalMeta) ||
    (await Bun.file(discarded).text()) !== firstBytes
  )
    throw new Error(
      "Journal trash changed or disagreed with the full cleanup preview",
    );
  const recoverLogs =
    "migration:review --restore-restorations --all-matching --verify --json --yes --archive-id " +
    changed.id +
    " ";
  for (const scope of [
    "--persistence mongodb",
    "--persistence orm --all-dialects",
    "--all",
    "--all --all-dialects " + changed.simulations[0].version,
  ]) {
    const partial = JSON.parse(migrate(mysql, recoverLogs + scope));
    if (
      partial.status !== "unchanged" ||
      partial.entries[0].reason !== "outOfScope" ||
      (await Bun.file(firstPath).exists()) ||
      (await Bun.file(discarded).text()) !== firstBytes
    )
      throw new Error("A partial selection restored a mixed journal");
  }
  const recoveredLogs = JSON.parse(
    migrate(postgres, recoverLogs + "--all --all-dialects"),
  );
  if (
    recoveredLogs.summary.restored !== 1 ||
    recoveredLogs.entries[0].targets.length !== 4 ||
    recoveredLogs.entries[0].archives[0].status !== "missing" ||
    (await Bun.file(discarded).exists()) ||
    (await Bun.file(journalReceipt).exists()) ||
    (await Bun.file(firstPath).text()) !== firstBytes ||
    (await Bun.file(join(cwd, recoveredLogs.journal)).json()).operation !==
      "restore-restorations" ||
    (await Bun.file(activeFile).text()) !== activeContents ||
    (await Bun.file(archived).exists()) ||
    (await Bun.file(mixed).exists()) ||
    restoredFor("--all --all-dialects").total !== 2 ||
    journalsFor("--all --all-dialects").total !== 0 ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(recoveredLogs))
  )
    throw new Error(
      "Unexpected mixed journal recovery, archive change or sensitive output",
    );
  // The confirmed date was preserved by recovery. A new removal resets
  // only the grace period. Neither audit may be removed by the purge.
  const removedAgain = JSON.parse(
    migrate(postgres, pruneLogs + "--all --all-dialects"),
  );
  const liveJournal = join(cwd, second.journal);
  const protectedPaths = [
    liveJournal,
    activeFile,
    join(cwd, recoveredLogs.journal),
    join(cwd, removedAgain.journal),
  ];
  const protectedContents = () =>
    Promise.all(protectedPaths.map((path) => Bun.file(path).text()));
  const beforePurge = await protectedContents();
  const emptyLogs = "migration:review --empty-restorations-trash --yes --json ";
  const earlyPurge = emptyLogs + "--force --reason maintenance ";
  const allEngines = "--all --all-dialects";
  const waiting = JSON.parse(migrate(mysql, emptyLogs + allEngines));
  if (
    removedAgain.summary.trash !== 1 ||
    waiting.status !== "unchanged" ||
    waiting.summary.protectedBy.gracePeriod !== 1 ||
    waiting.summary.total !== 1 ||
    journalsFor(allEngines).entries[0].purgeReason !== "gracePeriod"
  )
    throw new Error(
      "A newly discarded journal must receive a fresh grace period",
    );
  for (const scope of [
    "--persistence mongodb",
    "--persistence orm --all-dialects",
    "--all",
    allEngines + " " + changed.simulations[0].version,
  ]) {
    const partial = JSON.parse(migrate(mysql, earlyPurge + scope));
    if (
      partial.status !== "unchanged" ||
      partial.summary.protectedBy.outOfScope !== 1 ||
      (await Bun.file(discarded).text()) !== firstBytes
    )
      throw new Error("A partial purge affected a mixed restoration journal");
  }
  const previewLogs = JSON.parse(
    migrate(postgres, earlyPurge + "--dry-run " + allEngines),
  );
  if (
    previewLogs.summary.purge !== 1 ||
    previewLogs.summary.purgeBytes !== journalsFor(allEngines).summary.bytes
  )
    throw new Error(
      "The projected journal purge disagrees with the verified trash size",
    );
  const emptied = JSON.parse(migrate(postgres, earlyPurge + allEngines));
  if (
    emptied.status !== "completed" ||
    emptied.summary.purge !== 1 ||
    emptied.summary.trash !== 0 ||
    emptied.entries[0].targets.length !== 4 ||
    emptied.summary.purgeBytes !== previewLogs.summary.purgeBytes ||
    (await Bun.file(discarded).exists()) ||
    (await Bun.file(journalReceipt).exists()) ||
    (await Bun.file(join(cwd, emptied.journal)).json()).operation !==
      "empty-restorations-trash" ||
    JSON.stringify(await protectedContents()) !== JSON.stringify(beforePurge) ||
    journalsFor(allEngines).total !== 0 ||
    restoredFor(allEngines).total !== 1 ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(emptied))
  )
    throw new Error(
      "Unexpected mixed journal purge, side effect or sensitive output",
    );

  // Both pruning records refer to one mixed journal with four targets.
  // Only the first is old enough for an audit cleanup.
  const auditPath = join(cwd, cleaned.journal);
  const audit = await Bun.file(auditPath).json();
  audit.confirmedAt = new Date(Date.now() - 120 * 86400000).toISOString();
  const auditBytes = JSON.stringify(audit);
  await writeFile(auditPath, auditBytes);
  const auditTrash = join(baselineDir, "audit-trash", audit.id + ".json");
  const auditReceipt = auditTrash.replace(/\.json$/, ".receipt.json");
  const auditsFor = (action: string, scope = allEngines) =>
    JSON.parse(
      migrate(
        mysql,
        "migration:review " +
          action +
          " --json --audit-operation prune-restorations " +
          scope,
      ),
    );
  for (const [scope, count, prefix] of [
    ["--persistence mongodb", 1, "mongodb/mongodb/"],
    ["--persistence orm --all-dialects", 3, "orm/"],
  ] as const) {
    const page = auditsFor("--list-audits", scope);
    if (
      page.total !== 2 ||
      page.entries.some(
        (e: { targets: string[] }) =>
          e.targets.length !== count ||
          e.targets.some((key) => !key.startsWith(prefix)),
      )
    )
      throw new Error("Incorrect visible targets in mixed audit history");
  }
  if (auditsFor("--list-audits", "--persistence database").total !== 0)
    throw new Error("The direct database driver matched an ORM audit");
  const pruneAudits = "--prune-audits --yes";
  const recoverAudits = "--restore-audits --all-matching --yes";
  const emptyAudits = "--empty-audits-trash --yes";
  const forceAudits = emptyAudits + " --force --reason maintenance";
  const partialScopes = [
    "--persistence mongodb",
    "--persistence orm --all-dialects",
    "--all",
    allEngines + " " + changed.simulations[0].version,
  ];
  for (const scope of partialScopes)
    if (auditsFor(pruneAudits, scope).status !== "unchanged")
      throw new Error("A partial selection affected a mixed audit");
  if (
    auditsFor(pruneAudits).summary.trash !== 1 ||
    (await Bun.file(auditPath).exists()) ||
    (await Bun.file(auditTrash).text()) !== auditBytes ||
    (await Bun.file(auditReceipt).json()).kind !== "stele-audit-trash" ||
    auditsFor(emptyAudits).status !== "unchanged"
  )
    throw new Error("Incorrect mixed audit cleanup or grace period");
  for (const scope of partialScopes)
    if (
      auditsFor(recoverAudits, scope).status !== "unchanged" ||
      auditsFor(forceAudits, scope).status !== "unchanged" ||
      (await Bun.file(auditTrash).text()) !== auditBytes
    )
      throw new Error("A partial selection affected a trashed mixed audit");
  if (
    auditsFor("--restore-audits " + audit.id + " --yes").summary.restored !==
      1 ||
    (await Bun.file(auditReceipt).exists()) ||
    (await Bun.file(auditPath).text()) !== auditBytes ||
    auditsFor(pruneAudits).summary.trash !== 1 ||
    auditsFor(forceAudits).summary.purge !== 1 ||
    (await Bun.file(auditTrash).exists()) ||
    (await Bun.file(auditReceipt).exists()) ||
    auditsFor("--list-audits --trash").total !== 0 ||
    JSON.stringify(await protectedContents()) !== JSON.stringify(beforePurge)
  )
    throw new Error("Incorrect mixed audit recovery, purge or side effect");
  const history = JSON.parse(
    migrate(mysql, "migration:review --list-audits --json " + allEngines),
  );
  if (
    history.summary.invalid ||
    history.entries.filter(
      (e: { location: string }) => e.location === "audit-maintenance",
    ).length !== 4 ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(history))
  )
    throw new Error("Unexpected maintenance audits or sensitive output");

  // Reuse the three previously purged mixed files. Each is old enough for
  // its own policy, but no partial selection may move even one of them.
  await writeFile(archived, old);
  await writeFile(firstPath, firstBytes);
  await writeFile(auditPath, auditBytes);
  const cleanupFor = (flags: string) =>
    JSON.parse(migrate(mysql, "migration:cleanup --json " + flags));
  for (const scope of [
    ...partialScopes,
    "--persistence database --all-dialects",
  ]) {
    const partial = cleanupFor("--yes --purge-expired " + scope);
    if (
      partial.status !== "unchanged" ||
      partial.summary.trash ||
      partial.summary.purge
    )
      throw new Error("Partial cleanup changed a mixed history");
  }
  const cleanupPreview = cleanupFor("--dry-run " + allEngines);
  if (
    cleanupPreview.summary.trash !== 3 ||
    cleanupPreview.summary.purge !== 0 ||
    cleanupPreview.baselines.summary.trash !== 1 ||
    cleanupPreview.restorations.summary.trash !== 1 ||
    cleanupPreview.audits.summary.trash !== 1 ||
    (await Bun.file(archived).text()) !== old ||
    (await Bun.file(firstPath).text()) !== firstBytes ||
    (await Bun.file(auditPath).text()) !== auditBytes
  )
    throw new Error(
      "Unexpected combined cleanup preview or partial side effect",
    );
  const simulation = {
    servers,
    comparison: {
      retention: { keep: 1 },
      restorationRetention: { keep: 1 },
      auditRetention: { keep: 1 },
      autoCleanup: { afterReport: true },
    },
  };
  await writeFile(
    configFile,
    config.replace(
      "export default {",
      "export default {simulation:" + JSON.stringify(simulation) + ",",
    ),
  );
  const afterReport = async (scope: string) => {
    migrate(mysql, "migration:review --simulate --report " + scope);
    return Bun.file(
      join(cwd, ".stele/reports/migrations/latest/report.json"),
    ).json();
  };
  const limitedReport = await afterReport("--persistence mongodb");
  if (
    limitedReport.cleanup.status !== "unchanged" ||
    limitedReport.cleanup.scope.engines.join() !== "mongodb/mongodb"
  )
    throw new Error("Automatic cleanup exceeded MongoDB scope");
  const fullReport = await afterReport(allEngines);
  const automatic = fullReport.cleanup;
  if (
    automatic.status !== "completed" ||
    automatic.trigger !== "report" ||
    automatic.simulationId !== fullReport.id ||
    automatic.summary.trash !== 3 ||
    automatic.summary.purge !== 0 ||
    automatic.purgeExpired ||
    (await Bun.file(mixed).text()) !== old ||
    (await Bun.file(discarded).text()) !== firstBytes ||
    (await Bun.file(auditTrash).text()) !== auditBytes ||
    JSON.stringify(await protectedContents()) !== JSON.stringify(beforePurge) ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(automatic))
  )
    throw new Error("Automatic cleanup did not match the mixed preview");
  if (cleanupFor("--yes --purge-expired " + allEngines).status !== "unchanged")
    throw new Error("A second cleanup ignored the grace periods");

  // Reuse the same three files to test the scheduler without waiting 30 days.
  for (const path of [receipt, journalReceipt, auditReceipt]) {
    const meta = await Bun.file(path).json();
    meta.movedAt = new Date(Date.now() - 31 * 86400000).toISOString();
    await writeFile(path, JSON.stringify(meta));
  }
  const setSchedule = async (persistence: string, allDialects = false) => {
    const comparison = {
      ...simulation.comparison,
      cleanupSchedule: {
        everyMinutes: 60,
        persistence,
        allDialects,
        purgeExpired: true,
      },
    };
    await writeFile(
      configFile,
      config.replace(
        "export default {",
        "export default {simulation:" + JSON.stringify({ comparison }) + ",",
      ),
    );
  };
  const scheduled = (flag: string) =>
    JSON.parse(migrate(mysql, "migration:schedule --json " + flag));
  for (const driver of ["database", "orm", "mongodb"]) {
    await setSchedule(driver, driver !== "mongodb");
    const run = scheduled("--once");
    if (
      run.status !== "unchanged" ||
      run.cleanup.summary.purge !== 0 ||
      scheduled("--status").status !== "waiting"
    )
      throw new Error("The scheduler did not isolate " + driver + " history");
  }
  await setSchedule("all", true);
  const scheduledFiles = [
    mixed,
    discarded,
    auditTrash,
    receipt,
    journalReceipt,
    auditReceipt,
  ];
  await verifyDistributedSchedule(
    cwd,
    { postgres, mysql, mongodb: mongo },
    scheduledFiles,
    protectedPaths,
  );
  const previewSchedule = scheduled("--dry-run");
  const executed = scheduled("--once");
  if (
    previewSchedule.cleanup.summary.purge !== 3 ||
    executed.cleanup.trigger !== "schedule" ||
    executed.status !== "completed" ||
    executed.lastRun.purge !== 3 ||
    scheduled("--once").status !== "waiting" ||
    JSON.stringify(await protectedContents()) !== JSON.stringify(beforePurge) ||
    /private-|stele_users|stele_test|:\/\//.test(JSON.stringify(executed))
  )
    throw new Error("Unexpected mixed scheduled cleanup");
  for (const path of scheduledFiles)
    if (await Bun.file(path).exists())
      throw new Error("Scheduled purge left a file behind");
} finally {
  await rm(root, { recursive: true, force: true });
}
