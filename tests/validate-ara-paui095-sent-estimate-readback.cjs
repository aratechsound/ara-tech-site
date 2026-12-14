'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function run() {
  const { A, B, values, pdf } = await import('./paui027-fixture.mjs');
  values['/data/commercial/'+A]={...values['/data/commercial/'+A],
    offers:[{id:'offer',version:1,estimate_revision_id:'e1',issued_at:'2026-10-03T00:00:00Z'}],
    billings:[{id:'fixture-billing',invoice_document_id:'d2',state:'open',created_at:'2026-10-04T00:00:00Z'}]};
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((request, response) => {
    const file = path.join(root, new URL(request.url, 'http://localhost').pathname);
    if (!file.startsWith(root + path.sep)) return response.writeHead(403).end();
    try {
      response.setHeader('Content-Type', file.endsWith('.mjs') ? 'text/javascript' :
        file.endsWith('.css') ? 'text/css' : 'text/html');
      response.end(fs.readFileSync(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    const env = process.platform === 'linux' ? { ...process.env, LC_ALL: 'C.UTF-8' } : process.env;
    browser = await chromium.launch({ env });
    const host = 'http://127.0.0.1:' + server.address().port;
    const originalPath = '/data/sent-estimate-attachment/' + A + '/quote/quote1';
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: { width: mobile ? 390 : 1440, height: 900 },
        isMobile: mobile,
        hasTouch: mobile
      });
      const errors = [];
      const unintendedRequests = [];
      let originalReads = 0;
      let releaseCommercial;
      const commercial = new Promise(resolve => { releaseCommercial = resolve; });
      page.on('pageerror', error => errors.push(error.message));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, route => route.abort());
      await page.route('**/pa-ui/js/integration.mjs', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
          const owner = { user: { id: 'fixture-owner' }, access_token: 'fixture-only', expires_at: 9999999999 };
          export const workspaceAuth = {
            restore: async () => owner, current: async () => owner, subscribe: () => {}, logout: async () => {}
          };
          export const readUrl = key => '/api/pa-workspace-read?path=' + encodeURIComponent(key);
          export const legacyUrl = () => { throw Error('legacy was opened'); };
        `
      }));
      await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() !== 'GET' || url.pathname !== '/api/pa-workspace-read') {
          unintendedRequests.push({ method: request.method(), path: url.pathname });
          return route.abort();
        }
        const name = url.searchParams.get('path');
        if (name === '/data/desk-commercial-case/' + A) {
          await commercial;
          if (mobile) return route.fulfill({ status: 503, json: { ok: false } });
        }
        for (const id of [A, B]) {
          if (name === '/data/desk-commercial-case/' + id) return route.fulfill({ json: { ok: true, result: {
            ...values['/data/commercial/' + id],
            estimates:values['/data/commercial/' + id].estimates.map(e=>e.id==='e3'?{...e,delivery:{state:'sent'}}:e),
            state: { inquiry_id: id },
            summary: { inquiry_id: id, confirmation_readback: 'complete',
              current_estimate_revision_id:id===A?'e3':null,accepted_estimate_revision_id:id===A?'e1':null }
          } } });
        }
        if (name === originalPath) {
          ++originalReads;
          return route.fulfill({ contentType: 'application/pdf', body: pdf() });
        }
        if(['/data/document/'+A+'/d1','/data/document/'+A+'/d2','/data/document/'+A+'/d3'].includes(name))return route.fulfill({contentType:'application/pdf',body:pdf()});
        return route.fulfill({ json: { ok: true, result: values[name] ?? [] } });
      });
      try {
        await page.goto(host + '/pa-admin.html?mail-view=readonly');
        if (mobile) await page.locator('#mobile-case-list').click();
        await page.locator('[data-case="' + A + '"]').click();
        await page.locator('[data-tab="estimate"]').click();
        await page.getByText('見積・正式受注の履歴',{exact:true}).click();
        await page.locator('#estimate-commercial').getByText('商務・原本を取得中…', { exact: true }).waitFor();
        await page.getByRole('button', { name: '見積書_Gmail.pdf の拡大プレビュー', exact: true }).click();
        const preview = page.locator('dialog[open].pa-material-preview-dialog');
        await preview.getByRole('button', { name: '次のページ', exact: true }).click();
        await preview.locator('canvas[aria-label="PDF 2ページ"]').waitFor();
        const focus = preview.getByRole('button', { name: '次のページ', exact: true });
        assert(await focus.evaluate(element => element === document.activeElement));

        releaseCommercial();
        if (mobile) {
          await page.locator('#estimate-commercial .read-error').filter({ hasText: '商務・原本 読取に失敗しました' }).waitFor();
        } else {
          await page.locator('#estimate-commercial').getByText('現行見積', { exact: true }).waitFor();
        }
        assert(await preview.isVisible(), 'Independent commercial read closed the Gmail-original preview');
        assert(await focus.evaluate(element => element === document.activeElement), 'Preview focus was lost');
        assert(await preview.locator('canvas[aria-label="PDF 2ページ"]').isVisible());
        const download = page.waitForEvent('download');
        await preview.getByRole('link', { name: '原本をダウンロード', exact: true }).click();
        const savedFile = await download;
        assert.equal(savedFile.suggestedFilename(), '見積書_Gmail.pdf');
        assert.deepEqual(fs.readFileSync(await savedFile.path()), Buffer.from(pdf()));
        assert.equal(originalReads, 1, 'Independent read must not refetch the selected Gmail original');

        await preview.getByRole('button', { name: '閉じる', exact: true }).click();
        if(!mobile){
          const originals=page.locator('#estimate-original-grid');
          assert.equal(await page.locator('#estimate-commercial th').getByText('金額',{exact:true}).count(),0);
          assert.equal(await originals.locator('.material-card').count(),3);
          assert.match(await originals.locator('.material-card').first().innerText(),/顧客合意版/);
          assert.match(await originals.locator('.material-card').last().innerText(),/現行/);
          assert.match(await originals.locator('.material-card').last().innerText(),/送付済み/);
          await originals.getByRole('button',{name:'見積書_第3版.pdf の拡大プレビュー'}).click();
          await preview.locator('canvas[aria-label="PDF 1ページ"]').waitFor();
          const currentDownload=page.waitForEvent('download');
          await preview.getByRole('link',{name:'原本をダウンロード'}).click();
          assert.deepEqual(fs.readFileSync(await (await currentDownload).path()),Buffer.from(pdf()));
          await preview.getByRole('button',{name:'閉じる',exact:true}).click();
        }
        const views = mobile
          ? [['estimate', '#sent-estimate-grid', 'cases'], ['documents', '#material-grid', 'cases']]
          : [
              ['overview', '#overview-next-action', 'cases'],
              ['estimate', '#sent-estimate-grid', 'cases'],
              ['invoice', '#detail-card h2:has-text("請求状態")', 'cases'],
              ['conversation', '#case-mail-sync', 'cases'],
              ['schedule', '.schedule-hero', 'cases'],
              ['history', '#detail-card h2:has-text("案件・工程・メール監査")', 'cases'],
              ['documents', '#material-grid', 'cases']
            ];
        for (const [view, marker, group] of views) {
          await page.locator('[data-tab="' + view + '"]').click();
          if(view==='estimate'&&!await page.locator('#order-history').evaluate(node=>node.open))
            await page.getByText('見積・正式受注の履歴',{exact:true}).click();
          await page.locator(marker).waitFor();
          if (view === 'estimate') {
            await page.getByRole('button', { name: '見積書_Gmail.pdf の拡大プレビュー', exact: true }).click();
            await preview.waitFor();
          }
          await page.reload();
          const params = new URL(page.url()).searchParams;
          assert.equal(params.get('case'), A);
          assert.equal(params.get('tab'), view === 'overview' ? null : view, 'The URL must preserve the case view');
          assert.equal(params.get('mail-view'), 'readonly');
          if(view==='estimate')await page.getByText('見積・正式受注の履歴',{exact:true}).click();
          await page.locator(marker).waitFor();
          assert.equal(await page.locator('.globalnav button.active').getAttribute('data-top'), group);
          assert.equal(await page.locator('dialog[open]').count(), 0);
        }

        if(!mobile){
          await page.goto(host + '/pa-admin.html?case=' + A + '&tab=formal&mail-view=readonly');
          await page.getByRole('heading',{name:'見積・正式受注',exact:true}).waitFor();
          assert.equal(new URL(page.url()).searchParams.get('tab'),'estimate');
          await page.getByText('見積・正式受注の履歴',{exact:true}).click();
          for(const [tabName,grid,filename] of [['estimate','#estimate-original-grid','見積書_第1版.pdf'],['invoice','#commercial-original-grid','見積書_第2版.pdf']]){
            if(tabName==='invoice')await page.locator('[data-tab="invoice"]').click();
            const button=page.locator(grid).getByRole('button',{name:filename+' の拡大プレビュー'});
            await button.click();await preview.locator('canvas[aria-label="PDF 1ページ"]').waitFor();
            await preview.getByRole('button',{name:'閉じる',exact:true}).click();
          }
        }

        if (mobile) await page.locator('#mobile-case-list').click();
        await page.locator('[data-case="' + B + '"]').click();
        assert.equal(await page.locator('.globalnav button.active').getAttribute('data-top'), 'cases');
        assert.equal(new URL(page.url()).searchParams.get('tab'), null);
        await page.locator('[data-tab="estimate"]').click();
        await page.getByText('見積・正式受注の履歴',{exact:true}).click();
        await page.locator('#estimate-commercial').getByRole('cell', { name: '保存済み見積なし', exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '見積書_Gmail.pdf の拡大プレビュー' }).count(), 0);

        if (!mobile) {
          await page.goto(host + '/pa-admin.html?case=' + A + '&tab=unrecognized');
          await page.locator('#overview-next-action').waitFor();
          assert.equal(new URL(page.url()).searchParams.get('tab'), null);
          await page.goto(host + '/pa-admin.html?case=' + B + '&tab=invoice');
          await page.getByRole('heading', { name: '請求状態', exact: true }).waitFor();
          await page.locator('[data-case="' + B + '"][aria-pressed="true"]').waitFor();
          await page.reload();
          await page.getByRole('heading', { name: '請求状態', exact: true }).waitFor();
          assert.equal(await page.locator('dialog[open]').count(), 0);
          const inaccessible = '99999999-9999-4999-8999-999999999999';
          await page.goto(host + '/pa-admin.html?case=' + inaccessible + '&tab=invoice');
          await page.locator('[data-case="' + A + '"]').waitFor();
          assert.equal(await page.locator('#detail-card h2').count(), 0);
          assert.equal(await page.locator('[data-case][aria-pressed="true"]').count(), 0);
        }
        assert.deepEqual(unintendedRequests, []);
        assert.deepEqual(errors, []);
        console.log('PASS sent estimate preview and original remain bound after independent commercial ' +
          (mobile ? 'failure (390px touch)' : 'success (1440px)'));
        console.log('PASS saved case views and navigation state restore on reload with no mail POST ' +
          (mobile ? '(390px touch)' : '(1440px)'));
      } finally {
        releaseCommercial();
        await page.close();
      }
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
