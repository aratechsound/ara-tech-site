# API contract and historical evidence

## WKS-001: proven boundary

Source: PR #39, production source commit `287c636ed7b372c6ab44d5165205bdc364be3fde`, `js/work-batch-publish.mjs`, `js/admin.js`, and `docs/WKS-001-reviewed-scope.json`.

The local WKS-001 RETURN.md, EVIDENCE.json, pre-publication-return.md and finalizer/readback artifacts establish: Owner started the existing authenticated admin-session batch API once; Codex did not automate publish/OK clicks. This is NOT proof of a fully browser-free or unattended Codex execution. The documented missing prerequisite was a supported way to execute within the existing authenticated runtime without exporting browser credentials.

Authentication was existing Supabase user session -> `auth.getUser()` -> `work_admins.user_id` membership under RLS. Exact IDs 89–98 were pinned. Stored image SHA/MIME/size/decode were verified; only `image_usage_status` and `use_image_on_public_page` were CAS-updated when needed. Image approval triggers recorded actor/time/audit. A fresh row supplied `p_work_id` and `p_candidate_hash` to `publish_work_candidate`; published state was read back. Ambiguous RPC responses were never automatically retried. The finalizer only generated reports; it did not publish.

Independent after-work-posts.json and publication-audit.json showed all ten formally approved/published, image actor/time and ten image selection audits. Production/source byte hashes, HTTP/image SHA, sitemap and 20 rendered PC/mobile checks supported publication PASS. Original conversation Return remained HOLD in WKS-001. Current GitHub main and deployed Production may differ: inspect both; do not assume this old module exists in main.

## WKS-004 verified Production continuation (2026-11-05 JST)

The shared admin.html `#reviewed-api-publication` panel reused the automatically restored WORKS site session. The Owner activated `AK-69を正式公開` once for ID99 after its current event, hash and stored image were displayed. The generic `js/work-reviewed-publish.mjs` helper ran through that existing client, user/membership gate, image/hash verification, one existing RPC and row readback. No new credentials, token extraction, OK dialog, INSERT or upload occurred. This is a proven Owner-started in-session API route, not fully unattended Codex publication.

Independent Production readback confirmed ID99 published, pending cleared, approved actor/time present and approved_hash=candidate_hash. The actual public page `https://ara-tech.cc/works/2026-ak-69-live-tour-2026-road-to-toyota-arena-tokyo.html` returned HTTP200 with the existing image SHA, canonical/OGP/Event JSON-LD, official link and sitemap. Actual browser layouts at 1440x1000 and 390x844 showed the correct event/date/venue/PA category and decoded image without horizontal overflow. Existing 84 WORKS rows, Storage metadata, PA inquiry/progress and Gmail index hashes remained equal to the pre-activation baseline. Existing ten public pages and image SHA checks passed. Fixed WKS001_IDS and its module were not widened.

Local evidence for this execution is outputs/WKS-004/final: PUBLICATION_DB.json, HTTP_SEO.json, BROWSER_CHECKS.json, PRESERVATION.json and PC/MOBILE screenshots. Browser Return and formal ACK remain independently recorded in the final task report; publication success is not delivery proof.

## 現行の公開経路

管理画面の正式公開を一度実行する。既存の認証を使い、画像、ハッシュ、監査はシステムで処理する。公開画像の未確認許諾は unknown とし、入力や承認の追加条件にしない。新規公開と予約には正しい画像が必要。公開後はDB、画像、詳細、一覧、OGP、該当するEvent JSON-LD、sitemap、レスポンシブ表示を検証する。送信結果が不明なら対象行を読み戻す。

既存の認証済みAPIで publishReviewed を使う場合は、対象ID、DB候補ハッシュ、認証主体、Owner指示に基づく公開指定を渡す。画像検証は実際のStorageから行う。既存記事の編集は通常の認証済み画面で行い、公開状態と元の承認を保全する。
