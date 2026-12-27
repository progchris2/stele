#!/usr/bin/env bun
import { main } from "@progchris/stele-cli";
import manifest from "../package.json";

// Retain the installed Core version for existing scripts calling stele -v.
await main(process.argv.slice(2), manifest.version);
