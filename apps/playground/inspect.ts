import { Examples } from "./src/application";

console.log(JSON.stringify(await new Examples({ health: false }).contract(), null, 2));
