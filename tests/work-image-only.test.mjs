import test from 'node:test';
import assert from 'node:assert/strict';
import { replacePublishedImage } from '../js/work-image-only.mjs';

const source = 'https://www.instagram.com/lagoon_hiroshima/p/example/';
const post = { id: 24, is_published: true, updated_at: 'revision', lifecycle_status: 'upcoming', event_date: '2026-07-31', assignment_items: null, image_usage_status: 'confirmed' };
const file = { name: 'poster.jpg' };
const dependencies = () => ({ post, file, sourceUrl: source, normalize: async value => value,
    store: async () => ({ path: 'flyers/new.jpg', sha256: 'a'.repeat(64) }),
    update: async (original, payload) => ({ ...original, ...payload }) });

test('replacement preserves non-image fields, including legacy lifecycle and assignment', async () => {
    const result = await replacePublishedImage(dependencies());
    for (const key of ['id', 'is_published', 'updated_at', 'lifecycle_status', 'event_date', 'assignment_items']) assert.deepEqual(result[key], post[key]);
    assert.equal(result.flyer_path, 'flyers/new.jpg');
    assert.equal(result.public_image_source_url, source);
    assert.equal(result.public_image_sha256, 'a'.repeat(64));
});

test('rejects restricted images, drafts, missing source and absent file before upload', async () => {
    for (const patch of [{ post: { ...post, image_usage_status: 'not_permitted' } }, { post: { ...post, is_published: false } }, { file: null }, { sourceUrl: '' }, { sourceUrl: 'http://example.com' }]) {
        let uploaded = false;
        await assert.rejects(replacePublishedImage({ ...dependencies(), ...patch, store: async () => { uploaded = true; } }));
        assert.equal(uploaded, false);
    }
});

test('detects a conflicting update without attempting a second write', async () => {
    let writes = 0;
    await assert.rejects(replacePublishedImage({ ...dependencies(), update: async (current) => { writes++; assert.equal(current.updated_at, 'revision'); return null; } }), /最新/);
    assert.equal(writes, 1);
});

test('does not update the database if image validation or storage verification fails', async () => {
    for (const patch of [{ normalize: async () => { throw new Error('bad image'); } }, { store: async () => { throw new Error('readback failed'); } }]) {
        let writes = 0;
        await assert.rejects(replacePublishedImage({ ...dependencies(), ...patch, update: async () => { writes++; } }));
        assert.equal(writes, 0);
    }
});
