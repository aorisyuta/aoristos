# aoristos-contest Worker

Aoristos 公式サイトの「大会」ページ（`contest.html`）向けバックエンドです。
Cloudflare Workers と SQLite バックエンドの Durable Objects（無料枠対応）だけで動作し、外部データベースは不要です。

## デプロイ手順

```bash
cd workers/contest-worker
npx wrangler login
npx wrangler secret put ADMIN_PASSWORD
npx wrangler deploy
```

1. `ADMIN_PASSWORD` に出題・採点管理用のパスワードを設定します。
2. デプロイ完了後に表示される URL（例: `https://aoristos-contest.<サブドメイン>.workers.dev`）を、サイト側の `assets/config.js` にある `contestApiUrl` に記入します。
3. 本番公開後、必要に応じて `wrangler.toml` の `ALLOWED_ORIGINS` をサイトの本番 URL に絞って再デプロイします。

## API 概要

| メソッド | パス | 説明 |
| --- | --- | --- |
| `GET` | `/api/contests` | 公開中の大会一覧（管理者は下書き含む） |
| `GET` | `/api/contests/:id` | 大会詳細と問題一覧 |
| `POST` | `/api/contests/:id/submit` | 解答提出（`participant_name` 必須・受付コード発行） |
| `GET` | `/api/contests/:id/my-submissions?receipt=...` | 受付コード（またはクライアントトークン）で自分の解答・採点結果を確認 |
| `GET` | `/api/contests/:id/results` | 公開済み大会の得点一覧（順位表） |
| `POST` | `/api/admin/verify` | 管理者パスワード確認 |
| `POST` | `/api/admin/contests` | 大会・問題の作成 |
| `PATCH` | `/api/admin/contests/:id` | 大会・問題の更新（公開状態の変更含む） |
| `DELETE` | `/api/admin/contests/:id` | 大会の削除 |
| `GET` | `/api/admin/contests/:id/submissions` | 全提出解答の一覧取得（採点用） |
| `PATCH` | `/api/admin/submissions/:subId/grade` | 得点・コメントの保存（採点返却） |
| `POST` | `/api/admin/contests/:id/publish-results` | 大会ステータスを「結果公開」に変更 |
