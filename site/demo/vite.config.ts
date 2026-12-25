import { defineConfig } from "vite"

// Blume copies site/public to the site, so the demo is served at /demo/.
export default defineConfig({
  base: "/demo/",
  appType: "mpa",
  // With an older CSS target, light-dark() follows the system and not the theme of the docs.
  build: { cssTarget: "esnext", outDir: "../public/demo", emptyOutDir: true },
})
