import { Dataset } from "./src/dataset";

const target = process.env.ATLAS_DIR ?? "data";
const result = await new Dataset(target).generate();
console.log(JSON.stringify({ target, ...result }));
