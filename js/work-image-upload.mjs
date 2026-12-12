export const MAX_FLYER_BYTES = 10 * 1024 * 1024;
const imageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export const detectFlyerType = (bytes) => {
    if ([255, 216, 255].every((byte, index) => bytes[index] === byte)) return 'image/jpeg';
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
    if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
        && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
    return null;
};

export async function normalizeFlyer(file, decode = (value) => createImageBitmap(value)) {
    if (!file?.size || file.size > MAX_FLYER_BYTES) throw new Error('10 MB以下の画像を指定してください。');
    const bytes = await file.arrayBuffer();
    const type = detectFlyerType(new Uint8Array(bytes));
    if (!type) throw new Error('PNG・JPEG・WebPの画像を指定してください。');
    // Correct the container metadata and extension without re-encoding valid image bytes.
    const normalized = new File([bytes], `flyer.${imageExtensions[type]}`, { type });
    let decoded;
    try {
        decoded = await decode(normalized);
        if (!(decoded.width > 0 && decoded.height > 0)) throw new Error();
    } catch {
        throw new Error('画像を読み込めません。正しい画像ファイルを指定してください。');
    } finally {
        decoded?.close();
    }
    return normalized;
}

export const validateFlyerFile = async (file, decode) => imageExtensions[(await normalizeFlyer(file, decode)).type];

// Source provenance is independent of permission.
export const imageSourceUrl = (value) => {
    if (!value) return null;
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2000) {
        throw new Error('画像URLにはHTTPSのURLを入力してください。');
    }
    return url.href;
};

export async function fetchFlyerByUrl(url, fetchImpl = fetch) {
    const response = await fetchImpl(imageSourceUrl(url), {
        credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000)
    });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_FLYER_BYTES) {
        throw new Error('画像URLから画像を取得できません。');
    }
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_FLYER_BYTES) {
                await reader.cancel();
                throw new Error('10 MB以下の画像を指定してください。');
            }
            parts.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    return new Blob(parts);
}
