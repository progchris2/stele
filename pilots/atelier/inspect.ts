import { Atelier } from "./src/application";
const { version } = await Bun.file(
  new URL("./package.json", import.meta.url),
).json();
const catalog = await new Atelier().inspect();
console.log(
  JSON.stringify(catalog.openApi({ title: "Atelier", version }), null, 2),
);
