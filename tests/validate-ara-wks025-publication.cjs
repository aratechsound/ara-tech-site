const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const dir = path.join(__dirname, '../supabase/migrations');
const migration = readFileSync(path.join(dir, readdirSync(dir).find(name => name.endsWith('_wks_025_simplify_works_publication.sql'))), 'utf8');
const pending = 'publication_pending_approval';
const sha = 'f'.repeat(64);
const fixture = `
create role anon;
create role authenticated;
create schema auth;
create schema storage;
create table storage.objects (bucket_id text, name text);
create table work_posts (
    id bigint generated always as identity primary key, title text, venue text, area text, slug text,
    event_date date, lifecycle_status text default 'completed', performer_name text,
    official_announcement_url text, announcement_confirmed_on date,
    service_types text[] default '{pa_sound}', assignment_items text[], role_types text[], role_type text,
    is_published boolean default false, publish_at timestamptz, publication_review_status text,
    candidate_hash text, approved_hash text, approved_by uuid, approved_at timestamptz,
    rejected_by uuid, rejected_at timestamptz, flyer_path text not null default '',
    use_image_on_public_page boolean not null default false, image_usage_status text default 'unknown',
    public_image_sha256 text, public_image_source_url text, image_owner_instruction_ref text,
    image_publication_confirmed_by uuid, image_publication_confirmed_at timestamptz, review_image_url text,
    review_image_acquisition_method text
);
create table work_candidate_image_audit (
    work_id bigint, actor_user_id uuid, action text, selected boolean, candidate_hash text,
    source_url text, flyer_path text, image_sha256 text, details jsonb
);
create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('app.fixture_actor', true), '')::uuid
$$;
create function is_work_admin() returns boolean language sql stable as $$
    select coalesce(auth.uid() = '00000000-0000-4000-a000-000000000001'::uuid, false)
$$;
create function work_candidate_content_hash(w work_posts) returns text language sql stable as $$
    select repeat(md5(concat(w.title, w.venue, w.event_date, w.flyer_path, w.public_image_sha256)), 2)
$$;
create function set_work_candidate_hash() returns trigger language plpgsql as $$
begin
    if new.publication_review_status = '${pending}' then
        new.candidate_hash := work_candidate_content_hash(new);
    end if;
    return new;
end
$$;
create trigger work_posts_set_candidate_hash before insert or update on work_posts
for each row execute function set_work_candidate_hash();
create function reset_work_image_confirmation_on_change() returns trigger language plpgsql as $$ begin return new; end $$;
create function set_work_image_publication_confirmation() returns trigger language plpgsql as $$ begin return new; end $$;
create function audit_work_candidate_image_selection() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger aaa_work_posts_reset_image_confirmation before update on work_posts
for each row execute function reset_work_image_confirmation_on_change();
create trigger work_posts_set_image_confirmation before insert or update on work_posts
for each row execute function set_work_image_publication_confirmation();
create trigger work_posts_audit_image_selection after insert or update on work_posts
for each row execute function audit_work_candidate_image_selection();
insert into work_posts(title, venue, event_date, is_published, slug)
values ('Legacy public', 'Hall', '2020-03-01', true, 'legacy');
insert into work_posts(title, venue, event_date, lifecycle_status, assignment_items, is_published, slug)
values ('Legacy upcoming', 'LAGOON', '2020-03-01', 'upcoming', null, true, 'legacy-upcoming');
insert into storage.objects values ('work-flyers','flyers/test.png');
`;

(async () => {
    const db = new PGlite();
    const row = async (sql, args) => (await db.query(sql, args)).rows[0];
    const publish = (work, hash = work.candidate_hash) => row('select * from publish_work_candidate($1,$2)', [work.id, hash]);
    try {
        await db.exec(fixture);
        const before = await row("select to_jsonb(w) as data from work_posts w where slug='legacy'");
        await db.exec(migration);
        assert.deepEqual(await row("select to_jsonb(w) as data from work_posts w where slug='legacy'"), before);
        await assert.rejects(row("insert into work_posts(title, event_date, is_published) values ('Guest','2099-01-01',true)"), /verified flyer required/);
        await db.exec("set app.fixture_actor = '00000000-0000-4000-a000-000000000001'");
        const oldImageRow = await row("select * from work_posts where slug='legacy-upcoming'");
        const imageOnly = await row(`update work_posts set flyer_path='flyers/test.png', public_image_sha256=$1,
            public_image_source_url='https://www.instagram.com/lagoon_hiroshima/p/test/', review_image_url=null,
            review_image_acquisition_method='管理画面でファイル選択', image_usage_status='unknown',
            use_image_on_public_page=true, image_owner_instruction_ref=null where id=$2 returning *`, [sha, oldImageRow.id]);
        for (const key of ['title','venue','event_date','lifecycle_status','assignment_items','is_published','slug','publish_at']) {
            assert.deepEqual(imageOnly[key], oldImageRow[key], `image-only update changed ${key}`);
        }
        assert.ok(imageOnly.image_publication_confirmed_at);
        assert.equal((await row('select count(*)::int as count from work_candidate_image_audit where work_id=$1 and flyer_path=$2 and image_sha256=$3', [imageOnly.id, imageOnly.flyer_path, sha])).count, 1);
        const draft = await row("insert into work_posts(title,event_date) values ('Draft','2099-01-01') returning *");
        assert.equal(draft.is_published, false);
        await assert.rejects(row('update work_posts set is_published=true,publish_at=now() where id=$1', [draft.id]), /verified flyer required/);
        await assert.rejects(row("insert into work_posts(title,event_date,flyer_path,public_image_sha256,use_image_on_public_page) values ('Missing','2099-01-02','flyers/missing.png',$1,true)",[sha]), /verified flyer required/);
        const saved = await row("update work_posts set flyer_path='flyers/test.png',public_image_sha256=$1,use_image_on_public_page=true,publication_review_status=$2 where id=$3 returning *", [sha,pending,draft.id]);
        assert.equal(saved.image_usage_status,'unknown');
        assert.ok(saved.image_publication_confirmed_at);
        assert.equal((await row('select count(*)::int as count from work_candidate_image_audit where work_id=$1', [draft.id])).count,1);
        await assert.rejects(row("insert into work_posts(title,event_date) values (' draft ','2099-01-01')"), /duplicate WORKS event/);
        assert.equal((await publish(saved, '0'.repeat(64))).result, 'candidate_changed');
        await db.exec("set app.fixture_actor = '00000000-0000-4000-a000-000000000002'");
        assert.equal((await publish(saved)).result,'not_authorized');
        await db.exec("set app.fixture_actor = '00000000-0000-4000-a000-000000000001'");
        assert.equal((await publish(saved)).result,'published');
        const live = await row('select * from work_posts where id=$1',[draft.id]);
        assert.equal(live.approved_hash,live.candidate_hash);
        assert.equal(live.is_published,true);
        assert.equal((await publish(saved)).result,'invalid_state');
        const scheduled = await row("insert into work_posts(title,event_date,flyer_path,public_image_sha256,use_image_on_public_page,is_published,publish_at) values ('Scheduled','2099-01-01','flyers/test.png',$1,true,true,'2098-12-31T15:00Z') returning *", [sha]);
        assert.ok(scheduled.publish_at);
        assert.equal(scheduled.approved_hash,scheduled.candidate_hash);
        const restricted = await row("insert into work_posts(title,event_date,flyer_path,public_image_sha256,image_usage_status,publication_review_status) values ('Blocked','2099-01-01','flyers/test.png',$1,'not_permitted',$2) returning *",[sha,pending]);
        assert.equal((await publish(restricted)).result,'image_not_ready');
        await assert.rejects(row("update work_posts set image_usage_status='unknown',use_image_on_public_page=true where id=$1",[restricted.id]), /recorded flyer restriction/);
        await row("update work_posts set area='Updated area' where slug='legacy'");
        assert.equal((await row("select is_published from work_posts where slug='legacy'")).is_published, true);
        // Isolated approximation of the production WORKS RLS policies; no live identities.
        await db.exec(`alter table public.work_posts enable row level security;
            grant usage on schema public, auth to authenticated;
            grant select, update on public.work_posts to authenticated;
            create policy fixture_public_read on public.work_posts for select to authenticated using (is_published = true);
            create policy fixture_work_admin on public.work_posts for all to authenticated using (public.is_work_admin()) with check (public.is_work_admin());
            set role authenticated;`);
        await db.exec("set app.fixture_actor = '00000000-0000-4000-a000-000000000002'");
        const denied = await db.query("update work_posts set public_image_source_url='https://example.invalid/denied' where id=$1 returning id",[imageOnly.id]);
        assert.equal(denied.rows.length, 0, 'non-admin was able to update a published record');
        await db.exec("set app.fixture_actor = '00000000-0000-4000-a000-000000000001'");
        const allowed = await db.query("update work_posts set public_image_source_url='https://example.invalid/authorized' where id=$1 returning id",[imageOnly.id]);
        assert.equal(allowed.rows.length, 1, 'admin update was rejected');
        await db.exec('reset role');
        console.log('WKS-025 migration: historic records, required image, scheduled and pending publication, audit, duplicate and admin gates passed.');
    } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
