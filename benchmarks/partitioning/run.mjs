import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

const dir = process.argv[2];
const mode = process.argv[5];
if (mode && !["study", "explore"].includes(mode)) throw Error("Unknown run mode");
mkdirSync(dir);
const study = ["auto", 64, "variable", "minimax"];
const settings = mode === "explore" ? [...study, "windows", "dedicated", "combined"] :
  mode === "study" ? study :
  ["omitted", "auto", 32, 64, 128, 256, 512, 1024, 2048, "token", "variable"];
for (const setting of settings) {
  const args = [join(import.meta.dirname, "measure.mjs"), String(setting), ...process.argv.slice(3, 6)];
  const output = execFileSync(process.execPath, args, {
    encoding: "utf8", timeout: 600000, maxBuffer: 16 * 1024 * 1024,
  });
  const data = output.trimEnd().split("\n").at(-1);
  const report = JSON.parse(data);
  writeFileSync(join(dir, setting + ".json"), data + "\n", { flag: "wx" });
  console.error(setting, report.chosen, report.files, report.indexBytes, report.server ?? "");
}
