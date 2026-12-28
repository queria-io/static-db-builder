import { cp, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Copies the template, a search page with sample data, into a new or empty folder. */
export async function init(folder: string, version: string) {
  const target = resolve(folder);
  await mkdir(target, { recursive: true });
  // A new repository has a .git folder before anything else.
  const found = (await readdir(target)).filter((name) => name !== ".git");
  if (found.length) throw Error(`${target} is not empty. Give the name of a new folder`);
  await cp(fileURLToPath(new URL("../../template", import.meta.url)), target, { recursive: true });
  // npm leaves .gitignore out of packages, so the template has it without the dot.
  await rename(join(target, "gitignore"), join(target, ".gitignore"));
  const file = join(target, "package.json");
  const settings = JSON.parse(await readFile(file, "utf8"));
  settings.name = packageName(basename(target));
  settings.dependencies["static-db-builder"] = `^${version}`;
  await writeFile(file, JSON.stringify(settings, null, 2) + "\n");
  return target;
}

/** npm accepts lowercase letters, digits, and some symbols in a name. */
const packageName = (folder: string) =>
  folder.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "search-page";
