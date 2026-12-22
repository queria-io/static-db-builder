import { readPlanner } from "./planner/plan.js";
export { readPlanner as defaultPlanner };

// An app imports `search` from sdb.config.ts, which also imports the build helpers.
// Resolve them here so that DuckDB and Node.js modules stay out of the app.
function nodeOnly(): never {
  throw Error("Build indexes in Node.js");
}
export {
  nodeOnly as build,
  nodeOnly as pull,
  nodeOnly as check,
  nodeOnly as describeSource,
  nodeOnly as csv,
  nodeOnly as parquet,
  nodeOnly as fdl,
  nodeOnly as httpPublished,
};
