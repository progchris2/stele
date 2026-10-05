#!/usr/bin/env bun
import { run } from "../src/cli";

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
