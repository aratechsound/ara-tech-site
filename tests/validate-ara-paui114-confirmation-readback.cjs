const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFixture } = require('./helpers/ara-case-fixture.cjs');
const { createService } = require('../api/_pa-commercial.cjs');

async function main() {
    const { confirmationDisplayState, selectConfirmationContext } = await import('../js/pa-confirmation-display.mjs');
    const { db, actor, fetchImpl } = await createFixture();
    const target = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';
    const empty = '33333333-3333-4333-8333-333333333333';
    try {
        await db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
        for (const [caseId, name] of [[target,'target'],[other,'other'],[empty,'empty']]) {
            await db.query(`insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,event_date)
                values($1,$2,'Fixture','customer@example.invalid','PA_EVENT','new_inquiry','2026-11-01')`,[caseId,'PA-TEST-'+name]);
        }
        async function addOffers(caseId, count) {
            const { rows } = await db.query(`
                insert into pa_contract_offers(id,inquiry_id,version,expires_at,issued_by,snapshot,snapshot_sha256,quote_pdf,quote_sha256)
                select gen_random_uuid(),$1,i,now()+interval '1 day',$2,'{}'::jsonb,
                    encode(sha256(convert_to('{}','UTF8')),'hex'),decode(repeat('ab',20),'hex'),
                    encode(sha256(decode(repeat('ab',20),'hex')),'hex')
                from generate_series(1,$3) as i returning id,version`,[caseId,actor,count]);
            await db.query(`insert into pa_contract_tokens(offer_id,token_hash,state)
                select id,encode(sha256(convert_to(id::text,'UTF8')),'hex'),
                  case when version=1 and inquiry_id=$2 then 'active' else 'revoked' end
                from pa_contract_offers where inquiry_id=$1`,[caseId,target]);
            return rows;
        }
        const otherIds = new Set((await addOffers(other,215)).map(offer=>offer.id));
        const own = await addOffers(target,123);
        const activeId = own.find(offer=>offer.version===1).id;
        const allowed = new Set(own.map(offer=>offer.id));
        let interruption, pages = 0;
        const service = createService({
            fetchImpl:async (endpoint, options={})=>{
                const url=new URL(endpoint);
                assert.equal(options.method||'GET','GET','Snapshot never writes to the database');
                if(url.pathname.endsWith('/pa_contract_tokens')){
                    pages++;
                    const scope=url.searchParams.get('offer_id');
                    assert.match(scope||'',/^in\.\([a-f0-9,-]+\)$/);
                    const ids=scope.slice(4,-1).split(',');
                    assert(ids.every(id=>allowed.has(id)&&!otherIds.has(id)));
                    assert.equal(url.searchParams.get('select'),'offer_id,state');
                    if(interruption==='failure'&&ids.includes(activeId))return {ok:false,status:503,json:async()=>({})};
                    if(interruption==='partial'&&ids.includes(activeId)){
                        const fetched=await fetchImpl(endpoint,options);
                        return {...fetched,json:async()=>(await fetched.json()).filter(token=>token.offer_id!==activeId)};
                    }
                }
                return fetchImpl(endpoint,options);
            }
        });
        const display = snapshot=>confirmationDisplayState(selectConfirmationContext(snapshot));
        let snapshot=await service.snapshot(target);
        assert.equal(snapshot.confirmation_readback,'complete');
        assert.equal(snapshot.offers.length,123);
        assert.equal(snapshot.offers.find(offer=>offer.state==='active').id,activeId);
        assert.equal(pages,3);
        assert.equal(display(snapshot).key,'delivery_ambiguous');
        let desk=await service.deskCase(target);
        assert.equal(desk.summary.active_offer_id,activeId);
        assert.equal(desk.summary.confirmation_readback,'complete');
        assert.equal(display({offers:[{id:activeId,state:'active',version:1,expires_at:'2000-01-01'}]}).key,'expired');
        assert.equal(display(await service.snapshot(empty)).key,'not_issued');
        interruption='partial';
        snapshot=await service.snapshot(target);
        assert.equal(snapshot.confirmation_readback,'incomplete');
        assert.equal(display(snapshot).key,'incomplete');
        await assert.rejects(service.deskCase(target),/service_unavailable/);
        interruption='failure';
        snapshot=await service.snapshot(target);
        assert.equal(snapshot.confirmation_readback,'unavailable');
        assert.equal(display(snapshot).key,'unavailable');
        await assert.rejects(service.deskCase(target),/service_unavailable/);
        await db.query(`insert into pa_contracts(id,inquiry_id,version,confirmed_at,snapshot,snapshot_sha256)
            select id,inquiry_id,version,now(),snapshot,snapshot_sha256 from pa_contract_offers where id=$1`,[activeId]);
        snapshot=await service.snapshot(target);
        assert.equal(selectConfirmationContext(snapshot).accepted.id,activeId);
        assert.equal(display(snapshot).key,'accepted');
        interruption=null;
        await db.query("update pa_contract_tokens set state='accepted' where offer_id=$1",[activeId]);
        desk=await service.deskCase(target);
        assert.equal(desk.summary.accepted_contract_id,activeId);
        assert.equal(desk.summary.active_offer_id,null);
        console.log('PAUI-114 confirmation readback: 215 foreign offers, 123 case offers, missing/failed pages and accepted agreement PASS.');
    } finally {
        await db.close();
    }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
