import { Atlas } from "./src/application";
const { version } = await Bun.file(
  new URL("./package.json", import.meta.url),
).json();
const catalog = await new Atlas().inspect();
console.log(
  JSON.stringify(catalog.openApi({ title: "Atlas", version }), null, 2),
);
