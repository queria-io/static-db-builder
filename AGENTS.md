# Working on static-db-builder

- Write everything in English, including code comments, commit messages, and pull request titles. Commit subjects appear in GitHub Release notes.
- Run `npm test` and `npm run typecheck` after a change.
- When you change the behavior of the public API, the CLI, or the config, update the README and `docs/` in the same change.
- `test/docs.test.mjs` fails when an entry point, an exported name, or a setting is missing from the English or Japanese docs. Describe it there. List a name as internal in the test only if SDB alone uses it.
- Do not change the version by hand. When a merge to main contains a `feat`, `fix`, or breaking change (`!`) commit, the next version is decided, a tag and a GitHub Release are created, and the package waits for approval on npm. It is published when a maintainer approves it on npmjs.com. Until 1.0, breaking changes (`!`) and `feat` raise x in 0.x, and `fix` raises the last number.
- The documentation is in `docs/` and is built into a site with Blume. English is the original, and `docs/ja/` and `README.ja.md` are Japanese translations. When you change an English page, update its translation in the same change.
- To check for broken links, run `cd site && npm ci && npm run check`. To view the site on your machine, run `npm run dev`. `docs/live-demo.md` shows the demo in `site/demo`, which you build with `npm run demo:data && npm run demo`.
- `.github/workflows/docs.yml` deploys the site to https://sdb.staticdatabase.org. The site describes the version that npm installs: while `src/` on main has changes that are not on npm, it shows the docs of the last version on npm. A push to main that changes `docs/` or `site/`, and an hourly run after a version is approved on npm, deploy the new docs. The Worker settings are in `site/cloudflare.config.ts`.
- `skills/static-db-builder/SKILL.md` is the skill that users install for their agents. The npm package has it and the English docs. Keep the skill short, and point to a page of the docs instead of copying settings from it.
