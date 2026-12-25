import { readPlanner } from "./planner/plan.js";

// Keep the build and DuckDB out of browser and Worker bundles.
export function build(): never {
  throw Error("Build indexes in Node.js");
}
export const check = build;
export const defaultPlanner = { ...readPlanner, write: build };
