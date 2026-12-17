import { Atelier } from "./src/application";
const catalog = await new Atelier().inspect();
console.log(
  JSON.stringify(
    catalog.openApi({ title: "Atelier", version: "1.0.0" }),
    null,
    2,
  ),
);
