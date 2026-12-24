import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "static-db-builder-docs",
    compatibilityDate: "2026-12-01",
    domains: ["sdb.staticdatabase.org"],
    assets: { notFoundHandling: "404-page" },
  },
});
