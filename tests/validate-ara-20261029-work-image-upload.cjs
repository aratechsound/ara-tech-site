const assert = require('node:assert/strict');

(async () => {
    const { validateFlyerFile, imageSourceUrl } = await import('../js/work-image-upload.mjs');
    const jpeg = new File([new Uint8Array([255, 216, 255, 0])], 'misleading.png', { type: 'image/jpeg' });
    let closed = false;
    assert.equal(await validateFlyerFile(jpeg, async () => ({ width: 100, height: 200, close() { closed = true; } })), 'jpg');
    assert.equal(closed, true);
    await assert.rejects(validateFlyerFile(new File(['html'], 'fake.jpg', { type: 'image/jpeg' }), async () => { throw new Error('must not decode'); }), /画像を指定/u);
    await assert.rejects(validateFlyerFile(new File(['<svg/>'], 'fake.svg', { type: 'image/svg+xml' })), /画像を指定/u);
    await assert.rejects(validateFlyerFile({ type: 'image/jpeg', size: 10 * 1024 * 1024 + 1 }), /10 MB/u);
    await assert.rejects(validateFlyerFile(jpeg, async () => { throw new Error('corrupt'); }), /読み込めません/u);
    assert.equal(imageSourceUrl('https://www.instagram.com/lagoon_hiroshima/p/DerG7OEpZUL/'), 'https://www.instagram.com/lagoon_hiroshima/p/DerG7OEpZUL/');
    assert.equal(imageSourceUrl(''), null);
    assert.throws(() => imageSourceUrl('http://example.org/image.jpg'));
    assert.throws(() => imageSourceUrl('https://user:password@example.org/image.jpg'));
    const { normalizeFlyer, fetchFlyerByUrl } = await import('../js/work-image-upload.mjs');
    const bare = new File([await jpeg.arrayBuffer()], 'download', { type: 'application/octet-stream' });
    const normalized = await normalizeFlyer(bare, async (file) => {
        assert.equal(file.type, 'image/jpeg');
        return { width: 2, height: 3, close() {} };
    });
    assert.equal(normalized.name, 'flyer.jpg');
    assert.deepEqual(await normalized.arrayBuffer(), await bare.arrayBuffer());

    const blob = await fetchFlyerByUrl('https://example.org/download', async (url, options) => {
        assert.equal(url, 'https://example.org/download');
        assert.equal(options.credentials, 'omit');
        return new Response(await bare.arrayBuffer());
    });
    assert.deepEqual(await blob.arrayBuffer(), await bare.arrayBuffer());
    await assert.rejects(fetchFlyerByUrl('https://example.org/missing', async () => new Response(null, { status: 404 })), /取得できません/u);
    console.log('WORKS flyer input: actual format, extensionless binary, decoding, provenance, size and URL retrieval passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
