import { imageSourceUrl, normalizeFlyer } from './work-image-upload.mjs';

// Image-only replacement for an existing published record. The database triggers
// retain responsibility for confirmation and image audit records.
export async function replacePublishedImage({ post, file, sourceUrl, store, update, normalize = normalizeFlyer }) {
    if (!post?.id || !post.is_published || !post.updated_at) throw new Error('公開済みの投稿を読み直してください。');
    if (post.image_usage_status === 'not_permitted') throw new Error('この投稿には画像利用制限が記録されています。');
    if (!file) throw new Error('差し替える画像ファイルを選択してください。');
    const source = imageSourceUrl(sourceUrl);
    if (!source) throw new Error('画像の出典URLを入力してください。');
    const normalized = await normalize(file);
    const replacement = await store(normalized);
    const payload = {
        flyer_path: replacement.path,
        public_image_sha256: replacement.sha256,
        public_image_source_url: source,
        review_image_url: null,
        review_image_acquisition_method: '管理画面でファイル選択',
        image_usage_status: 'unknown',
        use_image_on_public_page: true,
        image_owner_instruction_ref: null
    };
    const result = await update(post, payload);
    if (!result) throw new Error('投稿が更新されました。最新の一覧を読み直してください。');
    return result;
}
