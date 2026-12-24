# Working on static-db-builder

- Write everything in English, including code comments, commit messages, and pull request titles. Commit subjects appear in GitHub Release notes.
- Run `npm test` and `npm run typecheck` after a change.
- When you change the behavior of the public API, the CLI, or the config, update the README and `docs/` in the same change.
- Do not change the version by hand. When a merge to main contains a `feat`, `fix`, or breaking change (`!`) commit, the next version is decided, a tag and a GitHub Release are created, and the package waits for approval on npm. It is published when a maintainer approves it on npmjs.com. Until 1.0, breaking changes (`!`) and `feat` raise x in 0.x, and `fix` raises the last number.
- The documentation is in `docs/` and is built into a site with Blume. English is the original, and `docs/ja/` and `README.ja.md` are Japanese translations. When you change an English page, update its translation in the same change.
- To check for broken links, run `cd site && npm ci && npm run check`. To view the site on your machine, run `npm run dev`.
- `.github/workflows/docs.yml` deploys the site to https://sdb.staticdatabase.org on every push to main that changes `docs/` or `site/`. The Worker settings are in `site/cloudflare.config.ts`.
