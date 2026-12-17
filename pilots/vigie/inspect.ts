import { Vigie } from "./src/application";
const catalog = await new Vigie().inspect();
console.log(
  JSON.stringify(
    catalog.openApi({ title: "Vigie", version: "1.0.0" }),
    null,
    2,
  ),
);
