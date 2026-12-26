import { checkSettings } from "../../../core/settings.js";
import type { HostPlugin } from "../../../core/host.js";
import { openDirectory } from "./storage.js";

/**
 * A folder on this machine, by default ./public/sdb. The files are deployed together with the app,
 * so the limits are low enough for common static hosting. With versioned, sdb deploy keeps every
 * version in the folder and switches between them, for a server that serves the folder itself.
 */
export function local(
  directory = "./public/sdb",
  options: { versioned?: boolean } = {},
): HostPlugin {
  checkSettings("local()", options, ["versioned"]);
  const { versioned = false } = options;
  if (versioned)
    return {
      delivery: "versioned",
      maxFiles: null,
      // Files are read into memory before they are copied.
      maxFile: 1024 ** 3,
      range: true,
      storage: () => openDirectory(directory),
    };
  return {
    delivery: "bundled",
    directory,
    maxFiles: 95_000,
    maxFile: 25 * 1024 ** 2,
    range: false,
  };
}
