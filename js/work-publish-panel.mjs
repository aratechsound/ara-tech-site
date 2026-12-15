import { missingPublicationFields, publishReviewed, readWorksAdministrator } from './work-reviewed-publish.mjs';
import { fetchFlyerByUrl, validateFlyerFile } from './work-image-upload.mjs';

export async function verifyStoredPublicationImage(client, bucket, post) {
    if (!post.flyer_path || post.flyer_path.includes('..')) throw new Error('invalid_storage_path');
    const { data } = client.storage.from(bucket).getPublicUrl(post.flyer_path);
    const file = await fetchFlyerByUrl(data.publicUrl);
    const bytes = await file.arrayBuffer();
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    if (sha256 !== post.public_image_sha256) throw new Error('image_sha256_mismatch');
    await validateFlyerFile(file);
    return { sha256, decoded: true };
}

const unresolved = new Set();

export function createReviewedPublishPanel({ client, bucket, container, reload, prepareImage, canProceed, workUrl }) {
    let busy = false;
    const show = (message, url) => {
        container.classList.remove('hidden');
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        status.textContent = message;
        container.replaceChildren(status);
        if (url) {
            const link = document.createElement('a');
            link.href = url;
            link.textContent = '公開ページを見る';
            container.append(link);
        }
        status.tabIndex = -1;
        status.focus();
    };

    return {
        async publish(candidate) {
            if (busy) return;
            const error = canProceed(candidate);
            if (error) return show(error);
            const missing = missingPublicationFields(candidate);
            if (missing.length) return show('不足項目を編集してください。' + missing.join('、'));
            if (unresolved.has(candidate.id) || sessionStorage.getItem('works:publish:' + candidate.id)) {
                return show('公開結果を確認してください。公開操作は再送していません。');
            }
            busy = true;
            show(candidate.title + 'の画像を検証して公開しています。');
            const attemptKey = 'works:publish:' + candidate.id;
            try {
                const actor = await readWorksAdministrator(client);
                if (actor.status !== 'ready') throw new Error('WORKS管理者権限を確認できません。');
                const post = await prepareImage(candidate);
                sessionStorage.setItem(attemptKey, post.candidate_hash);
                const result = await publishReviewed({
                    client, pin: post,
                    authorization: { workId: post.id, candidateHash: post.candidate_hash, actorId: actor.user.id, publish: true },
                    verifyImage: (work) => verifyStoredPublicationImage(client, bucket, work)
                });
                if (result.status === 'needs_readback') {
                    unresolved.add(post.id);
                    return show('公開結果を確認してください。公開操作は再送していません。');
                }
                sessionStorage.removeItem(attemptKey);
                if (!['published', 'already_published'].includes(result.status)) {
                    throw new Error('公開できませんでした。' + result.reason);
                }
                const url = workUrl(result.slug);
                show('公開しました。', url);
                try { await reload(post.id); }
                catch { show('公開しました。一覧を再読み込みしてください。', url); }
            } catch (error) {
                show(error.message);
            } finally {
                busy = false;
            }
        }
    };
}
