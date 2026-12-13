# ARA-TECH Codex instructions

## WORKS登録・公開

WORKSの公演登録、既存候補の再開、画像掲載、公開には .agents/skills/ara-works-publish/SKILL.md と docs/UPCOMING_EVENT_CODEX_WORKFLOW.md を適用する。明示呼出しは $ara-works-publish。PA案件とGmailは別の運用とする。

- 対象が特定されたOwnerの公開指示で、既存の認証済みWORKS管理画面または正規APIから公開まで行う。同じ承認を繰り返し求めない。公開指示のない原稿は下書きにする。
- 公式告知と開催日・会場・公演名を照合し、既存候補を再利用する。分かる時刻だけを入力する。
- 画像の第三者許諾について追加質問しない。未確認は内部で unknown と記録する。明示的な利用制限は尊重する。画像の取得・検証に失敗した投稿は下書きで保持し、ほかの投稿は続行する。
- 管理者認証・work_admins・RLS・Storageの制御を維持する。画像SHA-256、候補ハッシュ、操作担当者・日時と監査はシステムから記録する。既存の正式経路を使い、秘密情報抽出、直接SQLによる投稿操作や認証代行は行わない。
- 公開後は本番DB、詳細と一覧、画像、title、canonical、OGP、Event JSON-LD、sitemap、実表示を確認する。応答が不明なら同じ行を読み戻す。
- AraOS / ARA AI Company OS、CASE DESK、PA案件管理、Gmailは変更しない。
- 成果物は既存の保存経路へ置き、指定された元会話に一度返す。送信、本文表示、受領、正式ACKを記録する。

## WORKS API公開ランタイム

既存のWORKS管理者セッションを再利用する。未認証または失効時だけ正式な管理画面でOwner本人の操作を依頼し、同じ作業を再開する。Supabase DashboardとWORKS管理者セッションは別の権限。認証済み経路の技術的な不足は調査し、実際に本人操作が必要な場合を特定する。
