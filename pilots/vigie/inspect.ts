import { Vigie } from "./src/application";
const { version } = await Bun.file(
  new URL("./package.json", import.meta.url),
).json();
const catalog = await new Vigie().inspect();
console.log(
  JSON.stringify(catalog.openApi({ title: "Vigie", version }), null, 2),
);
