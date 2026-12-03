#!/usr/bin/env node
import { main } from "../src/cli.js";
import { UsageError } from "../src/plan.js";

main().catch((e) => {
  if (e instanceof UsageError || e?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
  console.error(e instanceof Error ? e.stack || e.message : e);
  process.exit(1);
});
