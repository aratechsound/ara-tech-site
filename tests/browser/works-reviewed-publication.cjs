const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQcGgAAAFkAOHHE8n2AAAAAElFTkSuQmCC', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const mock = String.raw`
export function createClient() {
    const hash = 'a'.repeat(64);
    const files = new Map();
    const rows = [{ id: 9, slug: 'existing', title: 'Existing flyer', is_published: true,
        lifecycle_status: 'completed', event_type: 'クラブ・DJイベント', event_date: '2020-05-12',
        flyer_path: 'flyers/existing.png', use_image_on_public_page: true }];
    const unauthenticated = location.search.includes('signed-out');
    window.workWrites = [];
    window.rpcCount = 0;
    const user = { id: 'fixture-admin', email: 'admin@example.test' };
    return {
        auth: {
            getSession: async () => ({ data: { session: unauthenticated ? null : { access_token: 'fixture-token' } } }),
            getUser: async () => ({ data: { user: unauthenticated ? null : user } })
        },
        storage: { from() { return {
            upload: async (name, file) => {
                if (location.search.includes('upload-fail')) return { error: new Error('Upload failed') };
                files.set(name, file);
                return { error: null };
            },
            download: async (name) => ({ data: files.get(name) }),
            getPublicUrl: (name) => ({ data: { publicUrl: 'https://flyer.example/stored/' + name } })
        }; } },
        from(table) {
            const filters = new Map();
            let payload;
            let inserting = false;
            function execute(one) {
                if (table === 'work_admins') return { data: { user_id: user.id } };
                if (payload) {
                    let row = rows.find((item) => item.id === filters.get('id'));
                    if (inserting) { row = { id: rows.length * 10 }; rows.push(row); }
                    if (!row) return { error: new Error('No matching row') };
                    Object.assign(row, payload, { candidate_hash: hash, updated_at: 'now' });
                    if (payload.flyer_path && payload.use_image_on_public_page) {
                        Object.assign(row, { image_publication_confirmed_at: 'now', image_publication_confirmed_by: user.id });
                    }
                    window.workWrites.push(structuredClone(row));
                    return { data: structuredClone(row) };
                }
                const result = rows.filter(row => [...filters].every(([key,value]) => row[key] === value));
                return { data: structuredClone(one ? result[0] : result) };
            }
            return {
                select() { return this; }, order() { return this; }, like() { return this; },
                neq() { return this; }, eq(key, value) { filters.set(key, value); return this; },
                insert(value) { inserting = true; payload = value; return this; },
                update(value) { payload = value; return this; },
                async single() { return execute(true); },
                async maybeSingle() { return execute(true); },
                then(resolve) { resolve(execute(false)); }
            };
        },
        async rpc(name, input) {
            if (name !== 'publish_work_candidate' || input.p_candidate_hash !== hash) throw new Error('unexpected RPC');
            window.rpcCount += 1;
            if (location.search.includes('unknown')) throw new Error('unknown response');
            const work = rows.find(row => row.id === input.p_work_id);
            Object.assign(work, { is_published: true, publication_review_status: null,
                approved_hash: hash, approved_at: 'now', approved_by: user.id });
            return { data: [{ result: 'published' }] };
        }
    };
}
`;

async function run() {
    const server = createServer(async (req, res) => {
        try {
            const { pathname } = new URL(req.url, 'http://localhost');
            if (pathname === '/admin.html') {
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.end(await readFile(path.join(root, 'admin.html')));
            } else if (/^\/js\/[a-z-]+\.m?js$/u.test(pathname)) {
                res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
                res.end(await readFile(path.join(root, pathname.slice(1))));
            } else if (pathname === '/api/work-review-image') {
                const sha = require('node:crypto').createHash('sha256').update(png).digest('hex');
                res.writeHead(200, { 'Content-Type': 'image/png', 'X-ARA-Image-SHA256': sha });
                res.end(png);
            } else res.writeHead(404).end();
        } catch { res.writeHead(500).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch(process.env.WORKS_TEST_CHANNEL ? { channel: process.env.WORKS_TEST_CHANNEL } : {});
        const base = 'http://127.0.0.1:' + server.address().port;
        const pageFor = async (query = '', viewport = { width: 1440, height: 1000 }) => {
            const page = await browser.newPage({ viewport });
            await page.route('**/*', (route) => {
                const url = route.request().url();
                if (url.startsWith(base + '/')) return route.continue();
                if (url.startsWith('https://cdn.jsdelivr.net/npm/@supabase/')) {
                    return route.fulfill({ contentType: 'text/javascript', body: mock, headers: { 'access-control-allow-origin': '*' } });
                }
                if (url.startsWith('https://flyer.example/')) {
                    return route.fulfill({ contentType: 'application/octet-stream', body: url.endsWith('/convert') ? gif : png, headers: { 'access-control-allow-origin': '*' } });
                }
                return route.abort();
            });
            await page.goto(base + '/admin.html' + query);
            return page;
        };
        const form = async (page, title) => {
            await page.locator('#post-title').fill(title);
            await page.locator('#post-date').fill('2099-11-15');
            await page.locator('#post-open-time').fill('22:00');
            await page.locator('#post-start-time').fill('22:30');
            await page.locator('#post-close-time').fill('27:00');
            await page.locator('#post-event-type').selectOption('クラブ・DJイベント');
            await page.getByRole('checkbox', { name: 'アーティストPAオペレート' }).check();
        };
        const write = (page) => page.evaluate(() => window.workWrites.at(-1));
        const save = async (page, mode) => {
            await page.locator('#post-publication-mode').selectOption(mode);
            if (mode === 'scheduled') await page.locator('#post-publish-at').fill('2099-11-14T10:30');
            await page.locator('#save-post').click();
            await page.locator('#post-status').waitFor({ state: 'visible' });
        };

        for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
            const page = await pageFor('', viewport);
            await form(page, 'Extensionless fixture');
            if (viewport.width === 390) {
                await page.locator('#post-review-image-url').fill('https://flyer.example/download');
            } else {
                const data = await page.evaluateHandle((bytes) => {
                    const transfer = new DataTransfer();
                    transfer.items.add(new File([Uint8Array.from(bytes)], 'download', { type: 'application/octet-stream' }));
                    return transfer;
                }, [...png]);
                await page.locator('#flyer-drop-zone').dispatchEvent('drop', { dataTransfer: data });
            }
            await save(page, 'pending');
            const draft = await write(page);
            assert.equal(draft.is_published, false);
            assert.equal(draft.image_usage_status, 'unknown');
            assert.equal(draft.use_image_on_public_page, true, await page.locator('#post-status').innerText());
            assert.match(draft.flyer_path, /\.png$/u);
            assert.match(draft.public_image_sha256, /^[0-9a-f]{64}$/u);
            assert.equal(draft.open_time, '22:00');
            assert.equal(draft.start_time, '22:30');
            assert.equal(draft.close_time, '27:00');
            assert.equal(draft.flyer_alt, 'Extensionless fixtureのフライヤー');
            assert.equal(draft.public_image_source_url, viewport.width === 390 ? 'https://flyer.example/download' : null);
            assert.equal(await page.locator('#post-time-evidence-confirmed').count(), 0);
            assert.equal(await page.locator('#post-image-expected-sha').count(), 0);
            assert.equal(await page.locator('#post-image-usage-status').count(), 0);
            const button = page.locator('#pending-posts').getByRole('button', { name: 'この公演を正式公開' });
            await button.click();
            await page.getByRole('link', { name: '公開ページを見る' }).waitFor();
            assert.equal(await page.evaluate(() => window.rpcCount), 1);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await page.getByRole('heading', { name: /Existing flyer/u }).waitFor();
            await page.close();
        }
        const conversion = await pageFor();
        await form(conversion, 'GIF conversion fixture');
        await conversion.locator('#post-review-image-url').fill('https://flyer.example/convert');
        await save(conversion, 'now');
        const converted = await write(conversion);
        assert.equal(converted.is_published, true, await conversion.locator('#post-status').innerText());
        assert.match(converted.flyer_path, /\.png$/u);
        assert.notEqual(converted.public_image_sha256, require('node:crypto').createHash('sha256').update(gif).digest('hex'));
        await conversion.close();

        for (const [mode, invalid] of [['draft', false], ['scheduled', false], ['now', true], ['now', false]]) {
            const page = await pageFor(invalid ? '' : (mode === 'now' ? '?upload-fail' : ''));
            await form(page, 'Save fixture');
            if (mode !== 'draft') await page.locator('#post-flyer').setInputFiles({
                name: 'flyer', mimeType: 'application/octet-stream', buffer: invalid ? Buffer.from('not an image') : png
            });
            await save(page, mode);
            const row = await write(page);
            assert.equal(row.is_published, mode === 'scheduled');
            assert.equal(row.publish_at, mode === 'scheduled' ? '2099-11-14T01:30:00.000Z' : null);
            if (mode === 'now') assert.match(await page.locator('#post-status').innerText(), /公開せず保存しました/u);
            await page.close();
        }
        const unknown = await pageFor('?unknown');
        await form(unknown, 'Uncertain fixture');
        await unknown.locator('#post-flyer').setInputFiles({ name: 'flyer', mimeType: 'image/png', buffer: png });
        await save(unknown, 'pending');
        const publish = unknown.locator('#pending-posts').getByRole('button', { name: 'この公演を正式公開' });
        await publish.click();
        await unknown.locator('#reviewed-api-publication').getByText(/公開操作は再送していません/u).waitFor();
        await publish.click();
        assert.equal(await unknown.evaluate(() => window.rpcCount), 1);

        const noSession = await pageFor('?signed-out');
        await noSession.locator('#login-panel').waitFor();
        assert.equal(await noSession.locator('#dashboard').isVisible(), false);
        console.log('WORKS desktop/mobile: drop, extensionless file/URL, GIF conversion, single publish, draft, scheduled, failed image and no-session paths passed.');
    } finally {
        await browser?.close();
        server.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
