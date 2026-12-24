# static-db-builder の作業規約

- 変更したら `npm test` と `npm run typecheck` を通してください。
- 公開 API・CLI・設定の挙動を変えたら、同じ変更で README と docs/ を更新してください。
- バージョンは手で変えません。main へのマージに `feat`、`fix`、互換性のない変更（`!`）のコミットがあると、次のバージョンが決まり、タグと GitHub Release が作られ、npm の承認待ちに入ります。メンテナーが npmjs.com で承認すると公開されます。1.0 になるまでは、互換性のない変更（`!`）と `feat` で 0.x の x を、`fix` で最後の数字を上げます。
