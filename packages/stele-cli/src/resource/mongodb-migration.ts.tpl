// Review the validator and MONGODB_URL before running this file.
import { isDeepStrictEqual } from "node:util";
import { MongoAdapter } from "stele-mongodb";

const name = "{{table}}";
const plan = await Bun.file(new URL("./versions/{{versionFile}}", import.meta.url)).json();
const validator = { $jsonSchema: plan.up.validator.$jsonSchema };
const client = MongoAdapter.connect(process.env.MONGODB_URL ?? "");
try {
  const db = client.db();
  const existing = await db.listCollections({ name }, { nameOnly: false }).next();
  if (!existing) {
    await db.createCollection(name, { validator, validationLevel: "strict", validationAction: "error" });
  } else {
    const options = existing.options;
    if (!isDeepStrictEqual(options?.validator, validator) ||
      (options?.validationLevel ?? "strict") !== "strict" ||
      (options?.validationAction ?? "error") !== "error")
      throw new Error("Existing collection {{table}} has different validation rules. Review its data and validator before migrating manually.");
  }
} finally {
  await client.close();
}
