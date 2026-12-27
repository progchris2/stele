import { Validator, type StandardSchemaV1 } from "stele-core";

const body: StandardSchemaV1<unknown, { username: string }> = {
  "~standard": {
    version: 1,
    vendor: "users",
    jsonSchema: {
      input: () => ({
        type: "object",
        required: ["username"],
        properties: { username: { type: "string" } },
      }),
    },
    validate(input) {
      if (
        typeof input !== "object" ||
        input === null ||
        !("username" in input) ||
        typeof input.username !== "string"
      )
        return { issues: [{ message: "Expected a username" }] };
      return { value: { username: input.username } };
    },
  },
};

export class CreateUserInput extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = { body };
}
