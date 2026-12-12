export const MAX_FLYER_BYTES = 10 * 1024 * 1024;
const imageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_FLYER_PIXELS = 32_000_000;

export const detectFlyerType = (bytes) => {
    if ([255, 216, 255].every((byte, index) => bytes[index] === byte)) return 'image/jpeg';
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
    if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
        && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
    if (['GIF87a', 'GIF89a'].includes(String.fromCharCode(...bytes.slice(0, 6)))) return 'image/gif';
    if (bytes.length >= 26 && bytes[0] === 66 && bytes[1] === 77) return 'image/bmp';
    if (bytes.length >= 16 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp'
        && ['avif', 'avis'].includes(String.fromCharCode(...bytes.slice(8, 12)))) return 'image/avif';
    return null;
};

async function renderFlyerAsPng(decoded) {
    const canvas = document.createElement('canvas');
    canvas.width = decoded.width;
    canvas.height = decoded.height;
    canvas.getContext('2d').drawImage(decoded, 0, 0);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

export async function normalizeFlyer(file, decode = (value) => createImageBitmap(value)) {
    if (!file?.size || file.size > MAX_FLYER_BYTES) throw new Error('10 MB以下の画像を指定してください。');
    const bytes = await file.arrayBuffer();
    const type = detectFlyerType(new Uint8Array(bytes));
    if (!type) throw new Error('対応形式の画像を指定してください。');
    const input = new Blob([bytes], { type });
    let decoded;
    try {
        try {
            decoded = await decode(input);
            if (!(decoded.width > 0 && decoded.height > 0)) throw new Error();
        } catch {
            throw new Error('画像を読み込めません。正しい画像ファイルを指定してください。');
        }
        if (decoded.width * decoded.height > MAX_FLYER_PIXELS) throw new Error('画像の画素数が上限を超えています。');
        const extension = imageExtensions[type];
        if (extension) return new File([input], `flyer.${extension}`, { type });
        const png = await renderFlyerAsPng(decoded);
        if (!png?.size || png.size > MAX_FLYER_BYTES) throw new Error('変換後の画像が10 MBを超えるか、保存できません。');
        return new File([png], 'flyer.png', { type: 'image/png' });
    } finally {
        decoded?.close();
    }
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
