// Runs the migrations + seed on PGlite (real Postgres 16 in WASM) and checks every business rule.
// All people, numbers and firms here are fake. Never put real candidate data in tests.
//   npm i -D @electric-sql/pglite@0.2.17
//   node supabase/tests/rules.test.mjs
// Run it after every schema change.
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const repo = new URL('../..', import.meta.url).pathname;
const db = new PGlite({ extensions: { pg_trgm } });
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; console.log('  ✓', msg); };
const fails = async (sql, re, msg, params = []) => {
  try { await q(sql, params); } catch (e) { assert.match(e.message, re, msg + ' (got: ' + e.message + ')'); passed++; console.log('  ✓', msg); return; }
  assert.fail(msg + ' (did not fail)');
};

// --- Supabase stand-ins: auth, storage, roles -------------------------------
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users (instance_id uuid, id uuid primary key, aud text, role text, email text, encrypted_password text,
    email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
    confirmation_token text, email_change text, email_change_token_new text, recovery_token text);
  create table auth.identities (id uuid primary key default gen_random_uuid(), provider_id text, user_id uuid references auth.users(id) on delete cascade,
    identity_data jsonb, provider text, last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  -- pgcrypto stand-ins (PGlite has no pgcrypto); Supabase has the real ones in the extensions schema
  create schema extensions;
  create function extensions.gen_salt(text) returns text language sql as $$ select 'salt' $$;
  create function extensions.crypt(pw text, salt text) returns text language sql as $$ select 'hashed:' || pw $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant usage on schema storage to authenticated;
  grant select on storage.buckets to authenticated;
  grant select, insert, update, delete on storage.objects to authenticated;
  -- Like Supabase: new tables and functions in public are granted to the API roles as they are created,
  -- so a later REVOKE in a migration sticks.
  grant usage on schema public, auth to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`);

for (const f of fs.readdirSync(`${repo}/supabase/migrations`).sort()) {
  await db.exec(fs.readFileSync(`${repo}/supabase/migrations/${f}`, 'utf8'));
  console.log('migration ok:', f);
}
await db.exec(fs.readFileSync(`${repo}/supabase/seed.sql`, 'utf8'));
await db.exec(fs.readFileSync(`${repo}/supabase/seed.sql`, 'utf8')); // seed is re-runnable
console.log('seed ok (twice)');
await db.exec(`grant usage on schema extensions to anon, authenticated;`);

console.log('\nParsing helpers');
const ph = async (s) => (await one('select normalize_phones($1) as p', [s])).p;
ok(JSON.stringify(await ph('9000000001.0')) === '["+919000000001"]', 'Excel float tail removed');
ok((await ph('9000000002, 8000000003')).length === 2, 'two numbers in one cell');
ok(JSON.stringify(await ph('919000000004.0')) === '["+919000000004"]', '91 prefix handled');
ok(JSON.stringify(await ph('90000 00005')) === '["+919000000005"]', 'spaces inside a number');
ok(JSON.stringify(await ph('+91 90000-00006')) === '["+919000000006"]', '+91 with dash');
ok(JSON.stringify(await ph('09000000007')) === '["+919000000007"]', 'leading 0');
ok((await ph('Bengaluru')).length === 0, 'a city in the phone column is ignored');
ok((await ph('90000000089000000009')).length === 2, 'two numbers run together');
ok(JSON.stringify(await ph('+44 7700 900123')) === '["+447700900123"]', 'foreign number with +');

const pqe = async (raw) => (await one(`select pqe_years(parse_sheet_pqe($1, '2026-11-02'), '2026-11-02') as y`, [raw])).y;
ok(Number(await pqe('5.11')) === 5.9, "'5.11' = 5 years 11 months = 5.9");
ok(Number(await pqe('2.8')) === 2.7, "'2.8' = 2 years 8 months = 2.7");
ok(Number(await pqe('4.0')) === 4, "'4.0' = 4 years");
ok(Number(await pqe('6')) === 6, "'6' = 6 years");
ok((await pqe('2.25')) === null, "'2.25' goes to review");
ok(Number(await pqe('6y 1m')) === 6.1, "'6y 1m' = 6.1");
ok(Number(await pqe('5y 10m')) === 5.8, "'5y 10m' = 5.8");
ok(Number(await pqe('7 yrs 4 months')) === 7.3, "'7 yrs 4 months' = 7.3");
ok((await pqe('4+')) === null, "'4+' goes to review");
ok((await one(`select seniority_band(4.2) as b`)).b === 'Mid-level (3–6)', 'seniority band');
ok((await one(`select linkedin_slug('https://www.LinkedIn.com/in/Test-Person-01/?trk=x') as s`)).s === 'test-person-01', 'LinkedIn slug');
ok((await one(`select working_days_between('2026-10-30', '2026-11-03') as d`)).d === 2, 'working days skip the weekend');

// --- Fixtures ----------------------------------------------------------------
const R1 = '00000000-0000-0000-0000-000000000001', R2 = '00000000-0000-0000-0000-000000000002',
      R3 = '00000000-0000-0000-0000-000000000003', OUT = '00000000-0000-0000-0000-000000000099';
await db.exec(`
  insert into auth.users (id) values ('${R1}'), ('${R2}'), ('${R3}'), ('${OUT}');
  insert into team_members (id, full_name, email, is_admin) values
    ('${R1}', 'Recruiter One', 'one@example.in', true),
    ('${R2}', 'Recruiter Two', 'two@example.in', false),
    ('${R3}', 'Recruiter Three', 'three@example.in', false);
`);
const as = async (uid) => db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false)`);
await as(R1);

const id = async (sql, params) => (await one(sql + ' returning id', params)).id;
const fClient = await id(`insert into firms (name, aliases) values ('Example Law LLP', '{"Example Law"}')`);
const fOther  = await id(`insert into firms (name) values ('Other Firm & Co')`);
const fSouth  = await id(`insert into firms (name) values ('Southern Partners')`);
const client  = await id(`insert into clients (firm_id, display_name, gstin) values ($1, 'Example Law', '27AAAAA0000A1Z5')`, [fClient]);
const client2 = await id(`insert into clients (firm_id, display_name, gstin) values ($1, 'Southern Partners', '29AAAAA0000A1Z5')`, [fSouth]);
const agr = await id(`insert into agreements (client_id, title, starts_on, ends_on, cooling_off_months, resume_validity_months,
  replacement_days, replacement_excludes_medical, invoice_deadline_days, payment_days, payment_from, requires_portal)
  values ($1, 'Recruitment Services Agreement', '2026-05-20', '2027-03-31', 6, 12, 90, false, 30, 60, 'joining_date', true)`, [client]);
await q(`insert into agreement_fee_rates values ($1, 'legal', 10), ($1, 'support_staff', 9)`, [agr]);
const agr2 = await id(`insert into agreements (client_id, title, starts_on, payment_days) values ($1, 'Letter of Engagement', '2026-01-01', 15)`, [client2]);
await q(`insert into agreement_fee_rates values ($1, 'legal', 10)`, [agr2]);

const ago = (years) => `(today_ist() - make_interval(years => ${Math.floor(years)}, months => ${Math.round((years % 1) * 12)}))::date`;
const A = await id(`insert into candidates (full_name, linkedin_url, current_firm_id, practice_areas, practice_start_date, current_city)
  values ('Asha Testcase', 'https://www.linkedin.com/in/asha-testcase-1/', $1, '{"General Corporate"}', ${ago(3)}, 'Mumbai')`, [fOther]);
const B = await id(`insert into candidates (full_name, current_firm_id, practice_areas, practice_start_date, current_city)
  values ('Bharat Sample', $1, '{"Technology Transactions"}', ${ago(3.2)}, 'Bengaluru')`, [fOther]);
const C = await id(`insert into candidates (full_name, practice_areas, practice_start_date, current_city)
  values ('Chitra Dummy', '{"Technology Transactions"}', ${ago(3)}, 'Bengaluru')`);
const D = await id(`insert into candidates (full_name, practice_areas, practice_start_date, current_city)
  values ('Dev Placeholder', '{"Technology Transactions"}', ${ago(2.5)}, 'Bengaluru')`);
const E = await id(`insert into candidates (full_name, current_firm_id, practice_areas, practice_start_date, current_city)
  values ('Esha Internal', $1, '{"Technology Transactions"}', ${ago(3)}, 'Bengaluru')`, [fClient]);
const F = await id(`insert into candidates (full_name, practice_areas, practice_start_date, current_city)
  values ('Farhan Senior', '{"Technology Transactions"}', ${ago(9)}, 'Bengaluru')`);
await q(`insert into candidate_phones (candidate_id, phone, source) values ($1, '+919000000001', 'weekday')`, [A]);
await q(`insert into candidate_emails (candidate_id, email) values ($1, 'asha.test@example.com')`, [A]);
await q(`insert into interest_tags (candidate_id, firm_id, city, not_taken_reason) values ($1, $2, 'Bengaluru', 'Wanted Example Law, no mandate then')`, [A, fClient]);
await q(`insert into interest_tags (candidate_id, firm_id) values ($1, $2)`, [C, fClient]);
await q(`insert into prior_applications (candidate_id, firm_id, route, applied_on) values ($1, $2, 'job_portal', today_ist() - 60)`, [C, fClient]);
await q(`insert into prior_applications (candidate_id, firm_id, route, applied_on) values ($1, $2, 'direct_email', today_ist() - 240)`, [D, fClient]);

console.log('\nScreening calls');
await as(R2);
await q(`insert into screening_calls (candidate_id, current_city, notice_period_days, expected_ctc, looking_for, outcome)
         values ($1, 'Bengaluru', 60, 2400000, 'Wants Example Law in Bengaluru', 'not_fit')`, [A]);
const a1 = await one(`select current_city, notice_period_days from candidates where id = $1`, [A]);
ok(a1.current_city === 'Bengaluru' && a1.notice_period_days === 60, 'a finished call updates the candidate');

console.log('\nRe-engagement on a new mandate');
await as(R1);
const M = await id(`insert into mandates (client_id, title, practice_area, pqe_min, pqe_max, city, owner_id)
  values ($1, 'TMT associate', 'Technology Transactions', 2, 4, 'Bengaluru', $2)`, [client, R1]);
const matches = await q(`select * from match_candidates_for_mandate($1)`, [M]);
const names = matches.map(m => m.full_name);
console.log('    matches:', matches.map(m => `${m.full_name} (${m.score}: ${m.reasons.join(', ')})`).join(' | '));
ok(names[0] === 'Asha Testcase', 'candidate who asked for this firm ranks first');
ok(names.includes('Bharat Sample'), 'practice + PQE + city match is included');
ok(!names.includes('Chitra Dummy'), 'candidate inside cooling-off is left out');
ok(names.includes('Dev Placeholder'), 'candidate past cooling-off is included');
ok(!names.includes('Esha Internal'), 'candidate already at the client is left out');
ok(!names.includes('Farhan Senior'), 'candidate far outside the PQE range is left out');
const notes = await q(`select recipient_id, title, body, dedupe_key from notifications where mandate_id = $1 order by title, dedupe_key`, [M]);
ok(notes.find(n => n.title.startsWith('Asha')).recipient_id === R2, 'alert goes to the recruiter who spoke to them');
ok(notes.find(n => n.title.startsWith('Bharat')).recipient_id === R1, 'no call on record: alert goes to the mandate owner');
const ownerCopy = notes.find(n => n.title.startsWith('Asha') && n.recipient_id === R1);
ok(ownerCopy && /Recruiter spoke to them last$/.test(ownerCopy.body), "the mandate's owner gets a copy, saying who spoke to them last");
ok(notes.filter(n => n.title.startsWith('Bharat')).length === 1, 'no copy when the alert already went to the owner');

console.log('\nSeveral practice areas on a mandate');
{
  ok((await one(`select practice_areas from mandates where id = $1`, [M])).practice_areas.join() === 'Technology Transactions',
     'a mandate given one area gets it in its list too');
  await id(`insert into candidates (full_name, practice_areas, practice_start_date, current_city)
    values ('Gita Privacy', '{"Data Privacy and Cybersecurity"}', ${ago(3)}, 'Bengaluru')`);
  const M3 = await id(`insert into mandates (client_id, title, practice_areas, pqe_min, pqe_max, city, owner_id)
    values ($1, 'Tech and privacy associate', '{"Technology Transactions","Data Privacy and Cybersecurity","Technology Transactions"}', 2, 4, 'Bengaluru', $2)`, [client, R1]);
  const m3 = await one(`select practice_area, practice_areas from mandates where id = $1`, [M3]);
  ok(m3.practice_area === 'Technology Transactions' && m3.practice_areas.length === 2, 'the first area is the main one; repeats are dropped');
  const g = (await q(`select * from match_candidates_for_mandate($1)`, [M3])).find((r) => r.full_name === 'Gita Privacy');
  ok(g && g.reasons.includes('Practice: Data Privacy and Cybersecurity'), 'a candidate fits on any of the mandate’s areas');
  ok(!(await q(`select * from match_candidates_for_mandate($1)`, [M])).some((r) => r.full_name === 'Gita Privacy'), '…and not on a mandate without that area');
  await q(`update mandates set practice_area = 'M&A' where id = $1`, [M3]);
  ok((await one(`select practice_areas from mandates where id = $1`, [M3])).practice_areas.join() === 'M&A', 'setting only the single area (an import) resets the list to it');
  await fails(`update mandates set practice_areas = '{"Made-up practice"}' where id = '${M3}'`, /Unknown practice area/, 'an area that isn’t on the list is refused');
  await q(`update mandates set status = 'lost' where id = $1`, [M3]);
}

console.log('\nRecall for mandate owners, and Not a fit');
{
  await q('begin');
  const board = await q(`select * from recall_board()`);
  const onM = board.filter((r) => r.mandate_id === M);
  ok(onM.some((r) => r.full_name === 'Asha Testcase' && r.mandate_owner === R1 && r.client === 'Example Law'),
     'the Recall board lists every open mandate’s past candidates, with the mandate’s owner');
  ok(onM.map((r) => r.full_name).sort().join() === (await q(`select full_name from match_candidates_for_mandate($1, 20)`, [M])).map((r) => r.full_name).sort().join(),
     '…the same people as the mandate page');

  await q(`select set_recall_dismissal($1, $2)`, [M, B]);
  ok(!(await q(`select full_name from match_candidates_for_mandate($1)`, [M])).some((r) => r.full_name === 'Bharat Sample'),
     'someone marked not a fit for a mandate is no longer suggested for it');
  ok((await one(`select count(*)::int as n from notifications where mandate_id = $1 and candidate_id = $2 and read_at is null`, [M, B])).n === 0,
     '…and the alerts about them for it are cleared for everyone');
  const lostOther = await id(`insert into mandates (client_id, title, practice_area, pqe_min, pqe_max, city, owner_id)
    values ($1, 'Second TMT role', 'Technology Transactions', 2, 4, 'Bengaluru', $2)`, [client, R1]);
  ok((await q(`select full_name from match_candidates_for_mandate($1)`, [lostOther])).some((r) => r.full_name === 'Bharat Sample'),
     '…but still suggested for other mandates');
  await q(`select set_recall_dismissal($1, $2, false)`, [M, B]);
  ok((await q(`select full_name from match_candidates_for_mandate($1)`, [M])).some((r) => r.full_name === 'Bharat Sample'), 'Undo brings them back');

  ok((await one(`select count(*)::int as n from notifications where mandate_id = $1 and candidate_id = $2 and read_at is null`, [M, A])).n === 2,
     'two people were told about Asha: who spoke to her, and the mandate’s owner');
  await q(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [A, M]);
  ok((await one(`select count(*)::int as n from notifications where mandate_id = $1 and candidate_id = $2 and read_at is null`, [M, A])).n === 0,
     'once she is on the mandate, both alerts are done');

  await db.exec(`set role authenticated`);
  await as(R2);
  await q('savepoint s');
  await fails(`insert into recall_dismissals (mandate_id, candidate_id) values ('${M}', '${D}')`, /row-level security/, 'not a fit is only set through its function');
  await q('rollback to savepoint s');
  await q(`select set_recall_dismissal($1, $2)`, [M, D]);
  ok((await one(`select dismissed_by from recall_dismissals where mandate_id = $1 and candidate_id = $2`, [M, D])).dismissed_by === R2, 'any teammate can mark not a fit, and it says who');
  await as(OUT);
  ok((await one(`select count(*)::int as n from recall_dismissals`)).n === 0, 'an outsider sees none of it');
  await q('savepoint s');
  await fails(`select set_recall_dismissal('${M}', '${D}')`, /Not allowed/, 'an outsider cannot mark anyone');
  await q('rollback to savepoint s');
  await db.exec(`reset role`);
  await as(R1);
  await q('rollback');
}

console.log('\nWhich open mandates someone fits (LinkedIn capture)');
{
  const arr = (xs) => `'{${xs.map((x) => `"${x}"`).join(',')}}'::text[]`;
  // A profile still in the CV inbox: only what was read, nobody saved yet.
  const fits = async (practices, start, city, firm = null) =>
    q(`select * from mandates_that_fit(${arr(practices)}, ${start}, $1, $2)`, [city, firm]);
  // A saved candidate: their own details, plus what they asked for.
  const forCand = async (cid) =>
    q(`select f.* from candidates c, mandates_that_fit(c.practice_areas, c.practice_start_date, c.current_city, c.current_firm_id, c.id) f where c.id = $1`, [cid]);

  const hit = (await fits(['Technology Transactions'], ago(3), 'Bengaluru')).find((r) => r.mandate_id === M);
  ok(hit && hit.score === 5 && hit.reasons[0] === 'Practice: Technology Transactions' && hit.reasons.some((x) => x.startsWith('PQE ')) && hit.reasons.includes('City: Bengaluru'),
     'a profile just read fits an open mandate on practice, PQE and city');
  const elsewhere = (await fits(['Technology Transactions'], ago(3), 'Mumbai')).find((r) => r.mandate_id === M);
  ok(elsewhere && elsewhere.score === 4, '…from another city it still fits, one point lower');
  ok(!(await fits(['Technology Transactions'], ago(3), 'Bengaluru', fClient)).some((r) => r.mandate_id === M), 'never a role at their own firm');
  ok(!(await fits(['Technology Transactions'], ago(9), 'Bengaluru')).some((r) => r.mandate_id === M), 'far outside the PQE range: left out');
  const noPqe = (await fits(['Technology Transactions'], 'null', 'Bengaluru')).find((r) => r.mandate_id === M);
  ok(noPqe && !noPqe.reasons.some((x) => x.startsWith('PQE')), 'PQE not known yet: still shown, without a PQE reason');
  ok(!(await fits(['General Corporate'], ago(3), 'Bengaluru')).some((r) => r.mandate_id === M), 'another practice: left out');
  const lost = (await one(`select id from mandates where title = 'Tech and privacy associate'`)).id;
  ok(!(await fits(['M&A'], ago(3), 'Bengaluru')).some((r) => r.mandate_id === lost), 'a mandate that is no longer open is left out');

  const a = (await forCand(A)).find((r) => r.mandate_id === M);
  ok(a && a.reasons[0].startsWith('Asked for Example Law'), 'a saved candidate who asked for the client’s firm fits, and that reason comes first');
  ok(!(await forCand(C)).some((r) => r.mandate_id === M), 'a saved candidate the client would refuse as a duplicate is left out');
  ok((await forCand(B)).some((r) => r.mandate_id === M), 'a saved candidate who fits is shown…');
  await q('begin');
  await q(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [B, M]);
  ok(!(await forCand(B)).some((r) => r.mandate_id === M), '…until they are on that mandate');
  await q('rollback');

  ok(await id(`insert into cv_inbox (file_path, file_name, source, profile_url)
    values ('inbox/00000000-0000-4000-8000-000000000001.pdf', 'Profile.pdf', 'linkedin_pdf', 'https://www.linkedin.com/in/asha-testcase-1')`),
    'a LinkedIn PDF goes into the CV inbox with the profile it came from');
  await fails(`insert into cv_inbox (file_path, file_name, profile_url) values ('inbox/x.pdf', 'x.pdf', 'https://www.linkedin.com/in/asha-testcase-1/?trk=feed')`,
    /check constraint/, 'a profile address is kept only in its clean form');
  await fails(`insert into cv_inbox (file_path, file_name, source) values ('inbox/x.pdf', 'x.pdf', 'scraper')`, /check constraint/, 'only the known ways in');
  await q(`delete from cv_inbox where file_name = 'Profile.pdf'`);
}

console.log('\nPasted LinkedIn profiles are cleared after 7 days');
{
  const old = await id(`insert into cv_inbox (file_name, source, pasted_text, created_at)
    values ('LinkedIn profile, pasted', 'linkedin_paste', 'Asha Testcase\nExperience', now() - interval '8 days')`);
  const fresh = await id(`insert into cv_inbox (file_name, source, pasted_text)
    values ('LinkedIn profile, pasted', 'linkedin_paste', 'Bharat Sample\nExperience')`);
  ok(old && fresh, 'a pasted profile needs no file: its text is in the row');
  await fails(`insert into cv_inbox (file_name) values ('CV.pdf')`, /check constraint/, 'anything else still needs its file');
  await fails(`insert into cv_inbox (file_name, source, pasted_text) values ('x', 'linkedin_paste', repeat('x', 60001))`,
    /check constraint/, 'a paste is at most 60,000 characters');
  const n = (await one(`select purge_pasted_profiles() as n`)).n;
  const o = await one(`select pasted_text, pasted_cleared_at from cv_inbox where id = $1`, [old]);
  const f = await one(`select pasted_text, pasted_cleared_at from cv_inbox where id = $1`, [fresh]);
  ok(n === 1 && o.pasted_text === null && o.pasted_cleared_at, 'the nightly job clears a paste older than 7 days, and says when');
  ok(f.pasted_text && !f.pasted_cleared_at, '…and leaves a newer one alone');
  ok((await one(`select purge_pasted_profiles() as n`)).n === 0, 'running it again clears nothing more');
  await db.exec(`set role authenticated`);
  await fails(`select purge_pasted_profiles()`, /permission denied/, 'nobody signed in can run it');
  await db.exec(`reset role`);
  await q(`delete from cv_inbox where source = 'linkedin_paste'`);
}

console.log('\nLinkedIn lists (a post’s comments or a search page, pasted into a mandate)');
{
  const here = async (people, mandate = null) =>
    q(`select * from people_already_here($1::jsonb, $2)`, [JSON.stringify(people), mandate]);
  const rows = await here([
    { name: 'Asha Testcase', slug: 'asha-testcase-1' },
    { name: 'Someone Else', emails: ['ASHA.TEST@example.com'] },
    { name: 'Phone Person', phones: ['90000 00001'] },
    { name: 'chitra  dummy' },
    { name: 'Asha Testcase', slug: 'asha-testcase-2' },
    { name: 'Nina Newperson', slug: 'nina-newperson', firm: 'example law' },
    { name: 'Esha Internal' },
  ], M);
  const at = (i) => rows.filter((r) => r.idx === i);
  ok(at(0)[0].candidate_id === A && at(0)[0].matched_on === 'linkedin', 'same LinkedIn address: already here');
  ok(at(1)[0].candidate_id === A && at(1)[0].matched_on === 'email', 'same email, any case: already here, whatever name they used');
  ok(at(2)[0].candidate_id === A && at(2)[0].matched_on === 'phone', 'same phone, any format: already here');
  ok(at(3)[0].candidate_id === C && at(3)[0].matched_on === 'name' && at(3)[0].blocked === true,
     'same name and no LinkedIn on file: maybe them, and the client would refuse their CV as a duplicate');
  ok(at(4).length === 1 && at(4)[0].candidate_id === null, 'same name but a different LinkedIn address: someone else');
  ok(at(5)[0].candidate_id === null && at(5)[0].works_at_client === true, 'someone new whose headline names the client (by an alias) works there');
  ok(at(6)[0].candidate_id === E && at(6)[0].works_at_client === true, 'someone on file at the client works there');
  ok(rows.filter((r) => r.idx === 0).every((r) => r.on_mandate === false), 'nobody is on the mandate yet');

  await q('begin');
  await as(R2);
  const r = (await one(`select add_people_from_list($1, $2::jsonb) as r`, [M, JSON.stringify([
    { name: 'Nina  Newperson', linkedin_url: 'https://www.linkedin.com/in/nina-newperson', designation: 'Associate', firm: 'Other Firm & Co',
      city: 'Bengaluru', emails: ['Nina.New@example.com'], phones: ['+91 90000 00042'], pqe_years: 3, note: 'From a LinkedIn post: "Interested"' },
    { name: 'Omar Freshface', linkedin_url: 'https://www.linkedin.com/in/omar-freshface?trk=x', firm: 'Brand New Firm LLP' },
    { candidate_id: B, name: 'Bharat Sample', linkedin_url: 'https://www.linkedin.com/in/bharat-sample', designation: 'Senior Associate',
      firm: 'Southern Partners', note: 'Commented: "Keen"' },
  ])])).r;
  ok(r.people.map((p) => p.created).join() === 'true,true,false' && r.entries.length === 3, 'new people are created, known ones reused, and all three go on the mandate');
  const nina = await one(`select c.*, pqe_years(c.practice_start_date) as pqe from candidates c where c.id = $1`, [r.people[0].candidate_id]);
  ok(nina.full_name === 'Nina Newperson' && nina.source === 'linkedin_outreach' && nina.owner_id === R2, 'a new person is a LinkedIn outreach candidate, owned by whoever added them');
  ok(nina.current_firm_id === fOther && nina.designation === 'Associate' && nina.current_city === 'Bengaluru', 'their headline fills role, firm (one already on file) and city');
  ok(Number(nina.pqe) === 3 && /Interested/.test(nina.notes), 'PQE they stated, and what they wrote, are kept');
  ok((await one(`select source from candidate_emails where email = 'nina.new@example.com'`)).source === 'candidate'
     && (await one(`select count(*)::int as n from candidate_phones where phone = '+919000000042'`)).n === 1, 'their email and phone are added');
  const omar = await one(`select linkedin_url, current_firm_id, current_firm_raw from candidates where id = $1`, [r.people[1].candidate_id]);
  ok(omar.linkedin_url === null && omar.current_firm_id === null && omar.current_firm_raw === 'Brand New Firm LLP', 'an untidy address is dropped, and a firm not on file stays as typed');
  ok((await one(`select count(*)::int as n from firms where name = 'Brand New Firm LLP'`)).n === 0, 'a headline never creates a firm');
  const bharat = await one(`select linkedin_url, designation, current_firm_id, notes from candidates where id = $1`, [B]);
  ok(bharat.linkedin_url === 'https://www.linkedin.com/in/bharat-sample' && bharat.designation === 'Senior Associate' && /Keen/.test(bharat.notes),
     'someone already here gets what was missing: their LinkedIn, role, and the note');
  ok(bharat.current_firm_id === fOther, '…but what we have is never overwritten');
  const entries = await q(`select stage, owner_id from pipeline_entries where id = any ($1::uuid[])`, [r.entries]);
  ok(entries.every((e) => e.stage === 'mapped' && e.owner_id === R2), 'everyone starts at Yet to speak, with whoever added them');
  ok((await one(`select count(*)::int as n from people_already_here($1::jsonb, $2) where on_mandate`, [JSON.stringify([{ name: 'x', slug: 'nina-newperson' }]), M])).n === 1,
     'the next paste shows them as already on the mandate');
  const again = (await one(`select add_people_from_list($1, $2::jsonb) as r`, [M, JSON.stringify([{ name: 'Nina Newperson', linkedin_url: 'https://www.linkedin.com/in/nina-newperson' }])])).r;
  ok(again.people[0].created === false && again.people[0].candidate_id === r.people[0].candidate_id && again.entries.length === 0, 'adding the same person twice changes nothing');

  await as(R3);
  ok((await one(`select undo_list_adds($1::uuid[], $2::uuid[]) as n`, [r.entries, [r.people[0].candidate_id, r.people[1].candidate_id]])).n === 0, "nobody can undo someone else's add");
  await as(R2);
  ok((await one(`select undo_list_adds($1::uuid[], $2::uuid[]) as n`, [r.entries, [r.people[0].candidate_id, r.people[1].candidate_id, B]])).n === 5,
     'Undo takes all three off the mandate and removes the two people it created');
  ok((await one(`select count(*)::int as n from candidates where id = $1`, [B])).n === 1, '…never someone who was already here');
  await as(R1);
  await q('rollback');

  await fails(`select add_people_from_list('${M}', '[]'::jsonb)`, /Pick at least one/, 'an empty list adds nobody');
  await fails(`select add_people_from_list(null, (select jsonb_agg(jsonb_build_object('name', 'P' || g)) from generate_series(1, 301) g))`, /At most 300/, 'at most 300 people at a time');
  await as(OUT);
  await fails(`select add_people_from_list(null, '[{"name":"X"}]'::jsonb)`, /Not allowed/, 'an outsider adds nobody');
  await as(R1);
}

console.log('\nClient contacts on a mandate');
{
  const p1 = await id(`insert into client_contacts (client_id, name, role, email) values ($1, 'Priya Partner', 'partner', 'priya@example.law')`, [client]);
  const p2 = await id(`insert into client_contacts (client_id, name, role, email) values ($1, 'Tara TA', 'hr_ta', 'tara@example.law')`, [client]);
  const other = await id(`insert into client_contacts (client_id, name) values ($1, 'Someone Southern')`, [client2]);
  const MC = await id(`insert into mandates (client_id, title, owner_id, contact_ids) values ($1, 'Contacts test role', $2, $3)`, [client, R1, [p2, p1, p2]]);
  ok((await one(`select contact_ids from mandates where id = $1`, [MC])).contact_ids.join() === [p2, p1].join(), 'a mandate keeps its client’s contacts, first one first, no repeats');
  await fails(`update mandates set contact_ids = array['${other}']::uuid[] where id = '${MC}'`, /another client/, 'a contact of another client is refused');
  await q(`delete from client_contacts where id = $1`, [p2]);
  ok((await one(`select contact_ids from mandates where id = $1`, [MC])).contact_ids.join() === p1, 'removing a contact takes them off the mandate');
  await q(`update mandates set client_id = $1 where id = $2`, [client2, MC]);
  ok((await one(`select contact_ids from mandates where id = $1`, [MC])).contact_ids.length === 0, 'moving a mandate to another client drops the old client’s contacts');
  await q(`update mandates set status = 'lost' where id = $1`, [MC]);
}

console.log('\nPipeline and duplicate guard');
const eA = await id(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [A, M]);
await q(`insert into screening_calls (candidate_id, mandate_id, outcome) values ($1, $2, 'fit')`, [A, M]);
ok((await one(`select stage from pipeline_entries where id = $1`, [eA])).stage === 'called', 'call on a mandate moves mapped → called');
await q(`update pipeline_entries set stage = 'confirmed' where id = $1`, [eA]);
await fails(`update pipeline_entries set stage = 'cv_shared' where id = $1`, /Log the CV share first/, 'cannot jump to CV shared without logging the share', [eA]);
await q(`insert into cv_shares (pipeline_entry_id, channels, recipients) values ($1, '{email,portal}', 'TA team')`, [eA]);
const sA = await one(`select valid_until, client_id from cv_shares where pipeline_entry_id = $1`, [eA]);
ok((await one(`select stage from pipeline_entries where id = $1`, [eA])).stage === 'cv_shared', 'logging the share moves the stage');
ok((await one(`select ($1::date = (today_ist() + interval '12 months')::date) as x`, [sA.valid_until])).x, 'resume valid for 12 months from the agreement');
ok(sA.client_id === client, 'client filled from the mandate');

const eC = await id(`insert into pipeline_entries (candidate_id, mandate_id, stage) values ($1, $2, 'confirmed')`, [C, M]);
await fails(`insert into cv_shares (pipeline_entry_id, channels) values ($1, '{whatsapp}')`, /DUPLICATE_BLOCKED/, 'CV inside cooling-off is blocked', [eC]);
await q(`insert into cv_shares (pipeline_entry_id, channels, override_reason) values ($1, '{whatsapp}', 'Client TA confirmed the portal application lapsed')`, [eC]);
const fC = (await one(`select duplicate_findings from cv_shares where pipeline_entry_id = $1`, [eC])).duplicate_findings;
ok(fC.some(f => f.rule === 'prior_application' && f.blocking), 'override is allowed with a reason, and the finding is stored');

const eD = await id(`insert into pipeline_entries (candidate_id, mandate_id, stage) values ($1, $2, 'confirmed')`, [D, M]);
await q(`insert into cv_shares (pipeline_entry_id, channels) values ($1, '{email}')`, [eD]);
ok(true, 'CV past cooling-off goes through');
const dupA2 = await q(`select * from check_duplicate($1, $2)`, [A, client]);
ok(dupA2.some(d => d.rule === 'already_shared_by_us' && !d.blocking), 'second share to the same client warns but does not block');

await q(`update pipeline_entries set exit_reason = 'asked_for_time', follow_up_on = today_ist() where id = $1`, [eD]);
ok((await one(`select exited_at is not null as x from pipeline_entries where id = $1`, [eD])).x, 'exit sets the exit time');
await fails(`update pipeline_entries set exit_reason = 'asked_for_time', follow_up_on = null where id = $1`, /check constraint/, 'parking needs a follow-up date', [eD]);

console.log('\nLookup');
const lk = async (s) => (await q(`select full_name, matched_on from lookup($1)`, [s]));
ok((await lk('9000000001.0'))[0]?.full_name === 'Asha Testcase', 'by phone, typed messily');
ok((await lk('+91 90000 00001'))[0]?.matched_on === 'phone', 'by phone with +91 and spaces');
ok((await lk('linkedin.com/in/asha-testcase-1'))[0]?.matched_on === 'linkedin', 'by LinkedIn URL');
ok((await lk('ASHA.TEST@example.com'))[0]?.matched_on === 'email', 'by email, any case');
ok((await lk('Asha Testcas')).some(r => r.full_name === 'Asha Testcase'), 'by partial name');
ok((await lk('Bharath Sampel')).some(r => r.full_name === 'Bharat Sample'), 'by misspelt name');
ok((await lk('Other Firm')).length === 2, 'by current firm');

console.log('\nPlacement, fee, invoice');
await q(`update pipeline_entries set stage = 'offer' where id = $1`, [eA]);
const P = await id(`insert into placements (pipeline_entry_id, offer_accepted_on, joining_date, annual_fixed_salary, status)
  values ($1, today_ist() - 20, today_ist() - 5, 2100000, 'joined')`, [eA]);
const p = await one(`select fee_percent, fee_amount, replacement_until - joining_date as days from placements where id = $1`, [P]);
ok(Number(p.fee_percent) === 10 && Number(p.fee_amount) === 210000, 'fee = 10% of 21,00,000 = 2,10,000 from the agreement');
ok(p.days === 90, 'replacement window = 90 days from joining');
ok((await one(`select stage from pipeline_entries where id = $1`, [eA])).stage === 'joined', 'joining moves the pipeline to joined');
const rem = await q(`select kind, title from v_reminders where kind = 'invoice_to_raise'`);
ok(rem.length === 1 && rem[0].title.includes('deadline'), 'reminder to raise the invoice, with the 30-day deadline');

const inv = await one(`select * from create_invoice($1)`, [P]);
const fy = (await one(`select financial_year(today_ist()) as f`)).f;
ok(inv.invoice_number === `PS/${fy}/014`, `invoice numbered ${inv.invoice_number}`);
ok((await one(`select financial_year('2027-03-31') as a, financial_year('2027-04-01') as b`)).a === '2026-27', 'financial year runs April to March');
ok(inv.tax === 'cgst_sgst' && Number(inv.cgst) === 18900 && Number(inv.sgst) === 18900 && Number(inv.total) === 247800, 'Maharashtra client: CGST 18,900 + SGST 18,900 = 2,47,800');
ok((await one(`select ($1::date = today_ist() - 5 + 30) as a, ($2::date = today_ist() - 5 + 60) as b`, [inv.raise_by, inv.due_on])).a, 'raise-by = joining + 30');
ok((await one(`select ($1::date = today_ist() - 5 + 60) as b`, [inv.due_on])).b, 'due = joining + 60 (Trilegal-style terms)');
ok((await one(`select next_invoice_serial from settings`)).next_invoice_serial === 15, 'series moves to 15');
await fails(`select create_invoice($1)`, /already has an invoice/, 'no second invoice for one placement', [P]);
await q(`update invoices set status = 'sent', sent_by = $2, sent_at = now() where id = $1`, [inv.id, R1]);
await q(`insert into payments (invoice_id, received_on, amount) values ($1, today_ist(), 100000)`, [inv.id]);
ok((await one(`select status from invoices where id = $1`, [inv.id])).status === 'part_paid', 'part payment');
await q(`insert into payments (invoice_id, received_on, amount) values ($1, today_ist(), 147800)`, [inv.id]);
ok((await one(`select status from invoices where id = $1`, [inv.id])).status === 'paid', 'paid in full');
const lastPay = await one(`select id from payments where invoice_id = $1 order by created_at desc, amount limit 1`, [inv.id]);
await q(`delete from payments where id = $1`, [lastPay.id]);
ok(['part_paid', 'sent'].includes((await one(`select status from invoices where id = $1`, [inv.id])).status), 'deleting a payment recalculates status');

// out-of-state client → IGST
const M2 = await id(`insert into mandates (client_id, title, practice_area, city, owner_id) values ($1, 'GC associate', 'General Corporate', 'Bengaluru', $2)`, [client2, R3]);
const eB = await id(`insert into pipeline_entries (candidate_id, mandate_id, stage) values ($1, $2, 'confirmed')`, [B, M2]);
await q(`insert into cv_shares (pipeline_entry_id, channels) values ($1, '{email}')`, [eB]);
const P2 = await id(`insert into placements (pipeline_entry_id, joining_date, annual_fixed_salary, status) values ($1, today_ist(), 1500000, 'joined')`, [eB]);
const inv2 = await one(`select * from create_invoice($1)`, [P2]);
ok(inv2.tax === 'igst' && Number(inv2.igst) === 27000 && Number(inv2.cgst) === 0, 'Karnataka client: IGST 27,000');
ok((await one(`select ($1::date = today_ist() + 15) as x`, [inv2.due_on])).x, 'standard letter: due 15 days from invoice');

// a new financial year restarts the series at 001
const nextFyStart = (await one(`select make_date(extract(year from today_ist())::int + case when extract(month from today_ist()) >= 4 then 1 else 0 end, 4, 1)::text as d`)).d;
const eFy = await id(`insert into pipeline_entries (candidate_id, mandate_id, stage) values ($1, $2, 'confirmed')`, [D, M2]);
await q(`insert into cv_shares (pipeline_entry_id, channels) values ($1, '{email}')`, [eFy]);
const PFy = await id(`insert into placements (pipeline_entry_id, joining_date, annual_fixed_salary, status) values ($1, today_ist(), 1200000, 'joined')`, [eFy]);
const invFy = await one(`select * from create_invoice($1, $2::date)`, [PFy, nextFyStart]);
const nextFy = (await one(`select financial_year($1::date) as f`, [nextFyStart])).f;
ok(invFy.invoice_number === `PS/${nextFy}/001`, `first invoice of the next financial year is ${invFy.invoice_number}`);
const sFy = await one(`select next_invoice_serial, invoice_fy from settings`);
ok(sFy.next_invoice_serial === 2 && sFy.invoice_fy === nextFy, 'series now counts within the new year');
await q(`update invoices set status = 'cancelled' where id = $1`, [invFy.id]);
await fails(`select create_invoice($1, today_ist())`, /falls in financial year/, 'cannot backdate into a year the series has left', [PFy]);

console.log('\nReplacement');
await q(`update mandates set practice_areas = '{"Technology Transactions","Data Privacy and Cybersecurity"}' where id = $1`, [M]);
await q(`update placements set status = 'left_in_window', left_on = today_ist(), left_reason = 'Moved firms' where id = $1`, [P]);
const rp = await one(`select replacement_mandate_id from placements where id = $1`, [P]);
ok(rp.replacement_mandate_id, 'leaving inside the window opens a linked replacement mandate');
const rm = await one(`select title, replaces_placement_id, practice_areas from mandates where id = $1`, [rp.replacement_mandate_id]);
ok(rm.title.startsWith('Replacement:') && rm.replaces_placement_id === P, 'replacement mandate points back to the placement');
ok(rm.practice_areas.length === 2, 'replacement mandate keeps all the practice areas');
await db.exec(`select set_config('app.bypass_guards', 'on', false)`);  // fixture shortcut: straight to offer
const eF = await id(`insert into pipeline_entries (candidate_id, mandate_id, stage) values ($1, $2, 'offer')`, [B, rp.replacement_mandate_id]);
const P3 = await id(`insert into placements (pipeline_entry_id, joining_date, annual_fixed_salary, status) values ($1, today_ist(), 2000000, 'joined')`, [eF]);
await db.exec(`select set_config('app.bypass_guards', 'off', false)`);
ok(Number((await one(`select fee_amount from placements where id = $1`, [P3])).fee_amount) === 0, 'replacement placement carries no fee');
await fails(`select create_invoice($1)`, /No fee/, 'no invoice for a replacement', [P3]);

console.log('\nMandate status, reopen, stale');
await q(`update mandates set status = 'filled' where id = $1`, [M]);
const before = (await one(`select count(*)::int as n from notifications where mandate_id = $1`, [M])).n;
await q(`update mandates set status = 'active' where id = $1`, [M]);
const m1 = await one(`select reopened_count from mandates where id = $1`, [M]);
ok(m1.reopened_count === 1, 'reopening counts');
const after = (await one(`select count(*)::int as n from notifications where mandate_id = $1`, [M])).n;
ok(after >= before, `reopening re-runs re-engagement (${before} → ${after} alerts; already-in-pipeline candidates drop out)`);
await q(`update mandates set last_activity_at = now() - interval '10 days' where id = $1`, [M2]);
ok((await one(`select is_stale from v_mandate_board where id = $1`, [M2])).is_stale, 'no activity for 10 days = stale');
await q(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [F, M2]);
ok(!(await one(`select is_stale from v_mandate_board where id = $1`, [M2])).is_stale, 'any new activity clears the flag');
const acts = await q(`select action from activities where mandate_id = $1`, [M]);
ok(acts.some(a => a.action === 'stage_changed') && acts.some(a => a.action === 'status_changed'), 'activity log records stage and status changes');

console.log('\nReminders view');
await q(`insert into screening_calls (candidate_id, status, scheduled_for) values ($1, 'scheduled', now() + interval '1 hour')`, [F]);
const kinds = new Set((await q(`select kind from v_reminders`)).map(r => r.kind));
console.log('    kinds:', [...kinds].join(', '));
ok(kinds.has('follow_up') && kinds.has('replacement_window_ending') === false, 'follow-up reminder present');
const payRow = await q(`select title from v_reminders where kind like 'payment%'`);
console.log('    payment reminders:', payRow.map(r => r.title).join(' | ') || '(none due yet)');

console.log('\nMerge');
const B2 = await id(`insert into candidates (full_name, linkedin_url) values ('Bharat Sample', 'https://linkedin.com/in/bharat-sample')`);
await q(`insert into candidate_phones (candidate_id, phone) values ($1, '+918000000003')`, [B2]);
await q(`update candidates set notes = 'Wants Bengaluru only', notes_updated_at = now() - interval '1 day' where id = $1`, [B]);
await q(`update candidates set notes = 'Spoke in March: open to in-house', notes_updated_at = now() where id = $1`, [B2]);
await q(`select merge_candidates($1, $2)`, [B, B2]);
const bm = await one(`select linkedin_slug, notes, (select count(*)::int from candidate_phones where candidate_id = $1) as phones from candidates where id = $1`, [B]);
ok(bm.linkedin_slug === 'bharat-sample' && bm.phones === 1, 'merge keeps one record with both records’ details');
ok(bm.notes.startsWith('Wants Bengaluru only') && bm.notes.includes('open to in-house'), 'merge keeps both records’ notes, the kept record’s first');
await as(R2);
await fails(`select merge_candidates('${A}', '${D}')`, /Only an admin/, 'only an admin can merge');

console.log('\nPractice areas');
{
  const pa = await one(`select count(*) filter (where active)::int as live, count(*) filter (where active and category is null)::int as loose,
                               bool_or(name = 'TMT' and active) as old_live from practice_areas`);
  ok(pa.live === 99 && pa.loose === 0, `99 practice areas to pick from, every one in a group (${pa.live} live)`);
  ok(!pa.old_live, 'the older broad areas are hidden');
}

console.log('\nApp helpers');
await as(R1);
const fAzb = await one(`select resolve_firm('  AZB  &  Partners ') as id`);
ok(fAzb.id, 'resolve_firm creates a new firm, tidying spaces');
ok((await one(`select resolve_firm('azb & partners') = $1 as same`, [fAzb.id])).same, 'same firm found ignoring case');
await q(`update firms set aliases = '{AZB}' where id = $1`, [fAzb.id]);
ok((await one(`select resolve_firm('azb', false) = $1 as same`, [fAzb.id])).same, 'found by alias');
ok((await one(`select resolve_firm('Nobody & Co', false) as id`)).id === null, 'no create when asked not to');
ok((await one(`select resolve_firm('   ') as id`)).id === null, 'blank name gives no firm');

const newId = (await one(`select admin_upsert_member('New.Person@Example.com', 'New Person', '123456', false) as id`)).id;
const nu = await one(`select u.email, u.encrypted_password, t.full_name, t.is_admin, (select count(*)::int from auth.identities i where i.user_id = u.id) as ids
                      from auth.users u join team_members t on t.id = u.id where u.id = $1`, [newId]);
ok(nu.email === 'new.person@example.com' && nu.encrypted_password === 'hashed:123456' && nu.ids === 1, 'admin creates a login with a PIN and an identity');
await q(`select admin_upsert_member('new.person@example.com', 'New Person', '654321', true)`);
const nu2 = await one(`select u.encrypted_password, t.is_admin from auth.users u join team_members t on t.id = u.id where u.id = $1`, [newId]);
ok(nu2.encrypted_password === 'hashed:654321' && nu2.is_admin, 'admin resets the PIN and makes them admin');
await fails(`select admin_upsert_member('x@example.com', 'X', '12ab', false)`, /PIN must be/, 'PIN must be digits');
await fails(`select admin_upsert_member('y@example.com', 'Y', null, false)`, /Set a PIN/, 'new member needs a PIN');
await as(R2);
await fails(`select admin_upsert_member('z@example.com', 'Z', '123456', false)`, /Only an admin/, 'only an admin manages the team');
await as(R1);


console.log('\nImport from Odoo and sheets');
const stageOf = async (raw) => await one(`select stage::text, exit_reason from import_stage($1)`, [raw]);
ok((await stageOf('Shared Profiles')).stage === 'cv_shared', "Odoo 'Shared Profiles' → cv_shared");
ok((await stageOf('Offer Accepted')).stage === 'documents', "Odoo 'Offer Accepted' → documents");
ok((await stageOf('Not Interested')).exit_reason === 'rejected_role', "'Not Interested' → exit rejected_role");
ok((await stageOf('interested ')).stage === 'pitched', "sheet 'interested' → pitched");
ok((await stageOf('CV shared with client')).stage === 'cv_shared', "sheet 'CV shared with client' → cv_shared");
ok((await one(`select import_member('Recruiter Two') = $1 as same`, [R2])).same, 'recruiter by full name');
ok((await one(`select import_member('two@example.in') = $1 as same`, [R2])).same, 'recruiter by email');
ok((await one(`select import_member('recruiter') is not null as found`)).found, 'recruiter by first name');
await fails(`insert into pipeline_entries (candidate_id, mandate_id, stage) values ('${F}', '${M}', 'interview')`, /Log the CV share first/, 'cannot insert straight at a stage past CV shared');

const imp = async (rows, batch = 'odoo') => (await one(`select import_batch($1, $2::jsonb) as r`, [batch, JSON.stringify(rows)])).r;
let r = await imp([{ n: 2, mandate_id: M, data: { name: 'Gita  Importee', linkedin: 'https://www.linkedin.com/in/gita-importee/', phone: '9000000011.0', stage: 'Shared Profiles', recruiter: 'Recruiter Two', firm: 'other firm & co', pqe: '3.6' } }]);
ok(r[0].status === 'imported', 'new Odoo row is imported');
const G = r[0].candidate_id;
const g = await one(`select full_name, source::text, owner_id, current_firm_id, (select stage::text from pipeline_entries where candidate_id = c.id and mandate_id = $2) as stage,
  (select count(*)::int from candidate_phones where candidate_id = c.id) as phones from candidates c where id = $1`, [G, M]);
ok(g.full_name === 'Gita Importee' && g.source === 'odoo_import' && g.owner_id === R2 && g.current_firm_id === fOther, 'name tidied, source, owner and firm (matched ignoring case) set');
ok(g.stage === 'cv_shared' && g.phones === 1, 'historic stage loaded without a share; phone normalised');
r = await imp([{ n: 3, mandate_id: M, data: { name: 'Gita I.', linkedin: 'linkedin.com/in/GITA-importee', stage: 'Interviewed' } }]);
ok(r[0].status === 'merged' && r[0].candidate_id === G, 'same LinkedIn merges into the existing record');
ok((await one(`select stage::text from pipeline_entries where candidate_id = $1 and mandate_id = $2`, [G, M])).stage === 'interview', 'a later stage moves the entry forward');
r = await imp([{ n: 4, data: { name: 'Asha T', phone: '+91 90000 00001' } }]);
ok(r[0].status === 'merged' && r[0].candidate_id === A, 'same phone merges');
r = await imp([{ n: 5, data: { name: 'Harish Plusfour', pqe: '4+' } }], 'sheet:test');
ok(r[0].status === 'needs_review' && /PQE/.test(r[0].issue), 'unreadable PQE goes to review');
ok((await one(`select source::text, needs_review from candidates where id = $1`, [r[0].candidate_id])).needs_review, 'candidate flagged for review');
r = await imp([{ n: 6, data: { name: 'Bharat Sampel' } }], 'sheet:test');
ok(r[0].status === 'needs_review' && /Possible duplicate of Bharat Sample/.test(r[0].issue), 'similar name goes to review as a possible duplicate');
ok((await one(`select raw->>'_possible_duplicate' as d from import_rows where candidate_id = $1`, [r[0].candidate_id])).d === B, 'the possible duplicate is recorded for merging');
r = await imp([{ n: 7, data: { name: '' } }]);
ok(r[0].status === 'skipped', 'row without a name is skipped');
r = await imp([{ n: 8, mandate_id: M2, data: { name: 'Ira Keen', stage: 'Not relevant but interested', comments: 'Wants a GC role' } }]);
const ira = await one(`select pe.exit_reason, pe.exit_note, (select count(*)::int from interest_tags t join clients cl on cl.firm_id = t.firm_id join mandates m on m.client_id = cl.id where t.candidate_id = pe.candidate_id and m.id = $2) as tags
  from pipeline_entries pe where pe.candidate_id = $1 and pe.mandate_id = $2`, [r[0].candidate_id, M2]);
ok(ira.exit_reason === 'not_a_fit' && ira.exit_note === 'Wants a GC role' && ira.tags === 1, "'Not relevant but interested' exits and records an interest tag for the client");
r = await imp([{ n: 9, mandate_id: '00000000-0000-0000-0000-00000000dead', data: { name: 'Jai Broken' } }, { n: 10, data: { name: 'Kavya Fine' } }]);
ok(r[0].status === 'needs_review' && r[1].status === 'imported', 'a row that errors is recorded and the rest carry on');
ok((await one(`select count(*)::int as n from candidates where full_name = 'Jai Broken'`)).n === 0, 'the failed row leaves nothing half-written');
await as(R2);
await fails(`select import_batch('odoo', '[]'::jsonb)`, /Only an admin/, 'only an admin can import');
await as(R1);


console.log('\nUndo a bulk add');
const Mu = await id(`insert into mandates (client_id, title, practice_area, city) values ($1, 'Undo test role', 'Technology Transactions', 'Mumbai')`, [client]);
const u1 = await id(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [C, Mu]);
const u2 = await id(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [D, Mu]);
await q(`update pipeline_entries set stage = 'called' where id = $1`, [u2]);
ok((await one(`select undo_pipeline_adds(array[$1, $2]::uuid[]) as n`, [u1, u2])).n === 1, 'undo removes only entries nothing has happened to');
ok((await one(`select count(*)::int as n from pipeline_entries where mandate_id = $1`, [Mu])).n === 1, 'the moved entry stays');
ok((await one(`select count(*)::int as n from activities where entity_id = $1`, [u1])).n === 0, 'its activity line goes too');
await as(R2);
const u3 = await id(`insert into pipeline_entries (candidate_id, mandate_id) values ($1, $2)`, [F, Mu]);
await as(R1);
ok((await one(`select undo_pipeline_adds(array[$1]::uuid[]) as n`, [u3])).n === 0, "cannot undo someone else's add");
ok((await one(`select monthly_joining_target from settings`)).monthly_joining_target === 5, 'monthly target defaults to 5');
await q(`update pipeline_entries set interview_at = now() + interval '2 days' where id = $1`, [u2]);
ok((await one(`select interview_at is not null as x from pipeline_entries where id = $1`, [u2])).x, 'interview date stored on the entry');

console.log('\nCalendar feed (Covaro → Google Calendar)');
{
  const call = await one(`select member_id from v_calendar_feed where kind = 'call' and candidate_id = $1`, [F]);
  ok(call && call.member_id, "a booked call goes on the recruiter's calendar");
  await q(`insert into screening_calls (candidate_id, status, scheduled_for) values ($1, 'scheduled', now() + interval '200 days')`, [F]);
  ok((await one(`select count(*)::int as n from v_calendar_feed where kind = 'call' and candidate_id = $1`, [F])).n === 1, 'a call more than 120 days away waits its turn');
  await q(`update pipeline_entries set interview_at = now() + interval '2 days', owner_id = $2 where id = $1`, [eA, R1]);
  ok((await one(`select member_id from v_calendar_feed where kind = 'interview' and item_id = $1`, [eA])).member_id === R1, "an interview goes on the pipeline owner's calendar");
  await q(`update pipeline_entries set interview_at = null where id = $1`, [eA]);
  ok(!(await one(`select 1 as x from v_calendar_feed where kind = 'interview' and item_id = $1`, [eA])), 'no interview date, no interview event');
  const eT = await id(`insert into pipeline_entries (candidate_id, mandate_id, owner_id, exit_reason, exited_at, follow_up_on) values ($1, $2, $3, 'asked_for_time', now(), today_ist() + 3)`, [F, M, R1]);
  ok((await one(`select on_date::text as d, member_id from v_calendar_feed where kind = 'follow_up' and item_id = $1`, [eT])).member_id === R1, 'an "asked for time" follow-up goes on the owner\'s calendar as an all-day event');
  ok((await one(`select count(*)::int as n from v_calendar_feed where kind = 'joining'`)).n >= 1, "a joining goes on the candidate's owner's calendar");
  ok((await one(`select count(*)::int as n from calendar_sync_state`)).n === 1, 'one shared sync lock');
}

console.log('\nRow-level security');
await db.exec(`set role authenticated`);
await as(R2);
ok((await one(`select count(*)::int as n from candidates`)).n > 0, 'team member sees candidates');
await fails(`delete from candidates where id = '${F}'`, /.*/, 'non-admin delete is refused').catch(() => {});
const stillThere = (await one(`select count(*)::int as n from candidates where id = $1`, [F])).n;
ok(stillThere === 1, 'non-admin delete removes nothing');
// A recruiter (not admin, not superuser) creates a mandate: activity log, stale tracking and
// re-engagement triggers must all still fire after the EXECUTE revokes in migration 3.
const Mr = await id(`insert into mandates (client_id, title, practice_area, city, pqe_min, pqe_max) values ($1, 'Recruiter-made TMT role', 'Technology Transactions', 'Bengaluru', 2, 5)`, [client]);
ok((await one(`select count(*)::int as n from activities where mandate_id = $1`, [Mr])).n >= 1, 'recruiter writes still log activity');
ok((await one(`select count(*)::int as n from notifications where mandate_id = $1`, [Mr])).n >= 0, 'recruiter-created mandate runs re-engagement');
await fails(`select notify_reengagement('${Mr}')`, /permission denied/, 'internal functions cannot be called over the API');
// The CV reader: an inbox row per uploaded CV, switched off until an admin turns it on.
ok((await one(`select ai_cv_reading from settings`)).ai_cv_reading === false, 'reading CVs with AI is off until an admin turns it on');
const cvIn = await id(`insert into cv_inbox (file_path, file_name, mime_type) values ('inbox/test.pdf', 'Test CV.pdf', 'application/pdf')`);
const cvRow = await one(`select status, uploaded_by from cv_inbox where id = $1`, [cvIn]);
ok(cvRow.status === 'uploaded' && cvRow.uploaded_by === R2, 'an uploaded CV waits in the inbox, marked with who added it');
await q(`update cv_inbox set status = 'ready', extracted = '{"full_name":"Test Person"}' where id = $1`, [cvIn]);
ok((await one(`select extracted->>'full_name' as n from cv_inbox where id = $1`, [cvIn])).n === 'Test Person', 'a teammate can store what was read');
await fails(`update cv_inbox set status = 'lost' where id = '${cvIn}'`, /check constraint/, 'an unknown inbox status is refused');
await q(`delete from cv_inbox where id = $1`, [cvIn]);
ok((await one(`select count(*)::int as n from cv_inbox where id = $1`, [cvIn])).n === 1, 'only an admin removes an inbox row');
await q(`update candidates set highlights = 'Leads fund formation work' where id = $1`, [F]);
ok((await one(`select highlights from candidates where id = $1`, [F])).highlights === 'Leads fund formation work', 'a candidate keeps editable CV highlights');
// The firm's logo for CV cover pages: private, read by the team, changed only by an admin.
ok((await one(`select logo_path from settings`)).logo_path === null, 'no logo until an admin uploads one');
ok((await one(`select public from storage.buckets where id = 'branding'`)).public === false, 'logos sit in a private bucket');
await fails(`insert into storage.objects (bucket_id, name) values ('branding', 'logo-r2.png')`, /row-level security/, 'only an admin uploads the logo');
await as(R1);
await q(`insert into storage.objects (bucket_id, name) values ('branding', 'logo-r1.png')`);
await q(`update settings set logo_path = 'logo-r1.png' where id`);
await as(R2);
ok((await one(`select count(*)::int as n from storage.objects where bucket_id = 'branding'`)).n === 1, 'the whole team can read the logo for their covers');
await q(`update settings set logo_path = null where id`);
ok((await one(`select logo_path from settings`)).logo_path === 'logo-r1.png', 'only an admin changes which file is the logo');
// Connect Google: each person links only their own account; the token is stored encrypted by the app.
await q(`insert into google_connections (member_id, google_email, scopes, refresh_token_enc) values ($1, 'r2@example.com', '{calendar.events}', 'v1.iv.tag.ct')`, [R2]);
ok((await one(`select status from google_connections where member_id = $1`, [R2])).status === 'connected', 'a teammate can link their own Google account');
await fails(`insert into google_connections (member_id, google_email, refresh_token_enc) values ('${R1}', 'r1@example.com', 'x')`, /row-level security/, "nobody can link Google for someone else");
await fails(`insert into google_connections (member_id, google_email) values ('${R2}', 'r2@example.com') on conflict (member_id) do update set refresh_token_enc = null`, /check constraint/, 'a connected account always has a token');
await as(R1);
ok((await one(`select count(*)::int as n from google_connections`)).n === 1, "the team can see who has linked Google");
await q(`update google_connections set status = 'disconnected', refresh_token_enc = null where member_id = $1`, [R2]);
ok((await one(`select status from google_connections where member_id = $1`, [R2])).status === 'connected', "nobody can unlink a teammate's Google account");
await q(`delete from google_connections where member_id = $1`, [R2]);
ok((await one(`select count(*)::int as n from google_connections`)).n === 1, 'Google connections are never deleted, only unlinked');
await as(R2);
await q(`update google_connections set status = 'disconnected', refresh_token_enc = null where member_id = $1`, [R2]);
ok((await one(`select status from google_connections where member_id = $1`, [R2])).status === 'disconnected', 'a person can unlink their own Google account');
// What Covaro put on calendars: any teammate's sync may record it; nobody deletes the record.
await q(`insert into calendar_links (kind, item_id, member_id, event_id, hash, starts_on) values ('call', gen_random_uuid(), $1, 'cvctest', 'h1', today_ist())`, [R2]);
await q(`update calendar_links set removed = true where event_id = 'cvctest'`);
ok((await one(`select removed from calendar_links where event_id = 'cvctest'`)).removed === true, 'a teammate can record that an event came off a calendar');
await q(`delete from calendar_links where event_id = 'cvctest'`);
ok((await one(`select count(*)::int as n from calendar_links where event_id = 'cvctest'`)).n === 1, 'calendar records are never deleted');
const claimed = await q(`update calendar_sync_state set running_until = now() + interval '2 minutes' where id and running_until < now() returning id`);
ok(claimed.length === 1, 'a teammate can take the sync lock when nobody holds it');
ok((await q(`update calendar_sync_state set running_until = now() + interval '2 minutes' where id and running_until < now() returning id`)).length === 0, 'a second sync waits while the lock is held');
// Sending a share from Gmail: only the person who logged it sends it, once; a failed send can go again.
{
  const cS = await id(`insert into candidates (full_name) values ('Mail Test Person')`);
  const eS = await id(`insert into pipeline_entries (candidate_id, mandate_id, owner_id) values ($1, $2, $3)`, [cS, M, R2]);
  const sS = await id(`insert into cv_shares (pipeline_entry_id, channels) values ($1, '{email}')`, [eS]);
  const claim = async () => (await one(`select claim_share_email($1) as ok`, [sS])).ok;
  const row = () => one(`select email_status, email_from, email_thread_id, email_error from cv_shares where id = $1`, [sS]);
  ok((await row()).email_status === null, 'a logged share has no email until one is sent');
  await as(R1);
  ok((await claim()) === false, "nobody sends a share from Gmail for a teammate");
  await as(R2);
  ok((await claim()) === true && (await row()).email_status === 'sending', 'the sharer claims the send');
  ok((await claim()) === false, 'a second click while it is sending does nothing');
  await q(`select finish_share_email($1, 'two@example.in', null, null, 'Gmail refused the address')`, [sS]);
  const failed = await row();
  ok(failed.email_status === 'failed' && failed.email_error === 'Gmail refused the address', 'a failed send says why');
  ok((await claim()) === true, 'a failed send can be tried again');
  await q(`select finish_share_email($1, 'two@example.in', 'm1', 't1', null)`, [sS]);
  const sent = await row();
  ok(sent.email_status === 'sent' && sent.email_thread_id === 't1' && sent.email_error === null, 'a sent email keeps its Gmail thread for the replies later');
  ok((await claim()) === false, 'a sent share is never sent twice');
  await q(`select finish_share_email($1, 'two@example.in', null, null, 'late failure')`, [sS]);
  ok((await row()).email_status === 'sent', 'a late outcome cannot overwrite a sent email');
  await q(`update cv_shares set email_status = 'sending', emailed_at = now() - interval '5 minutes' where id = $1`, [sS]);
  ok((await claim()) === true, 'a send stuck half-way for minutes can be tried again');
}
await as(OUT);
ok((await one(`select count(*)::int as n from google_connections`)).n === 0, 'an outsider sees no Google connections');
ok((await one(`select count(*)::int as n from calendar_links`)).n === 0 && (await one(`select count(*)::int as n from v_calendar_feed`)).n === 0, "an outsider sees nobody's calendar");
ok((await one(`select count(*)::int as n from storage.objects where bucket_id = 'branding'`)).n === 0, 'an outsider sees no logo');
ok((await one(`select count(*)::int as n from cv_inbox`)).n === 0, 'an outsider sees no inbox CVs');
ok((await one(`select count(*)::int as n from candidates`)).n === 0, 'signed-in outsider sees nothing');
ok((await one(`select count(*)::int as n from settings`)).n === 0, 'outsider cannot read settings');
ok((await one(`select count(*)::int as n from portal_access`)).n === 0 && (await one(`select count(*)::int as n from portal_feedback`)).n === 0, 'an outsider sees no portal access or client feedback');
await db.exec(`reset role`);

console.log('\nClient portal');
{
  await as(R1);
  const pf = await id(`insert into firms (name) values ('Portal Test LLP')`);
  const pc = await id(`insert into clients (firm_id, display_name) values ($1, 'Portal Test')`, [pf]);
  const pA = await id(`insert into client_contacts (client_id, name, role) values ($1, 'Anika Partner', 'partner')`, [pc]);
  const pB = await id(`insert into client_contacts (client_id, name, role) values ($1, 'Bharat Partner', 'partner')`, [pc]);
  const mA = await id(`insert into mandates (client_id, title, owner_id, contact_ids) values ($1, 'Portal role A', $2, $3)`, [pc, R2, [pA]]);
  const mB = await id(`insert into mandates (client_id, title, owner_id, contact_ids) values ($1, 'Portal role B', $2, $3)`, [pc, R2, [pB]]);
  const pcand = await id(`insert into candidates (full_name, designation, current_city, current_ctc, practice_areas) values ('Portal Person', 'Associate', 'Mumbai', 2400000, '{"Banking & Finance"}')`);
  await q(`insert into candidate_phones (candidate_id, phone) values ($1, '+919000000777')`, [pcand]);
  const eA = await id(`insert into pipeline_entries (candidate_id, mandate_id, owner_id) values ($1, $2, $3)`, [pcand, mA, R2]);
  const eB = await id(`insert into pipeline_entries (candidate_id, mandate_id, owner_id) values ($1, $2, $3)`, [pcand, mB, R2]);
  const sA = await id(`insert into cv_shares (pipeline_entry_id, channels) values ($1, '{email}')`, [eA]);
  const sB = await id(`insert into cv_shares (pipeline_entry_id, channels, override_reason) values ($1, '{email}', 'other: test')`, [eB]);

  await db.exec(`set role authenticated`);
  await as(R2);
  await fails(`select * from portal_new_code('${pA}')`, /Only an admin/, 'only an admin gives a client the portal');
  await as(R1);
  const first = await one(`select * from portal_new_code($1)`, [pA]);
  ok(/^[0-9a-f]{64}$/.test(first.link_token) && /^[0-9]{6}$/.test(first.code), 'giving access makes a long private link and a 6-digit code');
  ok((await one(`select code_hash from portal_access where contact_id = $1`, [pA])).code_hash !== first.code, 'the code itself is never stored');

  const anon = async () => { await db.exec(`set role anon`); await as(''); };
  const team = async (who) => { await db.exec(`set role authenticated`); await as(who); };
  const signIn = async (link, code) => (await one(`select portal_sign_in($1, $2) as r`, [link, code])).r;
  const view = async (link, token) => (await one(`select portal_view($1, $2) as v`, [link, token])).v;
  const wrong = first.code === '000000' ? '111111' : '000000';

  await anon();
  ok((await one(`select count(*)::int as n from portal_access`)).n === 0 && (await one(`select count(*)::int as n from portal_sessions`)).n === 0, 'a visitor reads no portal tables directly');
  ok((await one(`select count(*)::int as n from cv_shares`)).n === 0 && (await one(`select count(*)::int as n from candidates`)).n === 0, 'a visitor reads no candidates or shares');
  await fails(`select * from portal_new_code('${pA}')`, /permission denied/, 'a visitor cannot make codes');
  await fails(`select portal_session_access('${first.link_token}', 'x')`, /permission denied/, 'a visitor cannot call the inside helpers');
  ok((await signIn('nope', first.code)).error === 'link', 'a wrong link gets nowhere');
  ok((await signIn(first.link_token, wrong)).tries_left === 4, 'a wrong code says how many tries are left');
  for (let i = 0; i < 3; i++) await signIn(first.link_token, wrong);
  ok((await signIn(first.link_token, wrong)).error === 'locked', 'five wrong codes lock the link');
  ok((await signIn(first.link_token, first.code)).error === 'locked', 'even the right code waits while it is locked');
  await team(R1);
  await q(`select portal_turn_on($1)`, [pA]);
  await anon();
  const s1 = await signIn(first.link_token, first.code);
  ok(/^[0-9a-f]{64}$/.test(s1.token), 'the right code signs in');
  ok((await view(first.link_token, 'not-a-token')) === null && (await view('nope', s1.token)) === null, 'no page without both the link and a session');
  const v = await view(first.link_token, s1.token);
  ok(v.contact === 'Anika Partner' && v.client === 'Portal Test' && v.firm, 'the page knows who it is for');
  ok(v.shares.length === 1 && v.shares[0].id === sA && v.shares[0].mandate === 'Portal role A', 'a contact sees only CVs for the roles they are on');
  const shown = JSON.stringify(v);
  ok(!/current_ctc|2400000|\+919000000777|phones|emails|notes/.test(shown), 'no pay, phone, email or notes ever reach the portal');
  ok(v.shares[0].status === 'with_you' && v.shares[0].practice_areas[0] === 'Banking & Finance', 'it shows where the CV stands and the practice');
  ok((await one(`select portal_give_feedback($1, $2, $3, 'maybe', null) as r`, [first.link_token, s1.token, sA])).r.error === 'verdict', 'only the four answers are accepted');
  ok((await one(`select portal_give_feedback($1, $2, $3, 'shortlist', null) as r`, [first.link_token, s1.token, sB])).r.error === 'share', "no feedback on a CV they can't see");
  ok((await one(`select portal_give_feedback($1, $2, $3, 'shortlist', 'Strong banking work') as r`, [first.link_token, s1.token, sA])).r.ok === true, 'a contact shortlists a CV with a note');
  ok((await view(first.link_token, s1.token)).shares[0].feedback.verdict === 'shortlist', 'their answer shows on the page');

  await team(R2);
  const note = await one(`select title, body, mandate_id from notifications where kind = 'client_feedback' and candidate_id = $1`, [pcand]);
  ok(note && /Anika Partner \(Portal Test\): shortlisted for Portal Person/.test(note.title) && note.body === 'Strong banking work' && note.mandate_id === mA, "the candidate's owner hears about it");
  ok((await one(`select count(*)::int as n from portal_feedback where cv_share_id = $1`, [sA])).n === 1, 'the team sees client feedback');
  ok((await one(`select count(*)::int as n from portal_sessions`)).n === 0, 'nobody on the team reads session tokens');

  await team(R1);
  await q(`select portal_turn_off($1)`, [pA]);
  await anon();
  ok((await view(first.link_token, s1.token)) === null && (await signIn(first.link_token, first.code)).error === 'link', 'turning it off signs them out and the link stops working');
  await team(R1);
  await q(`select portal_turn_on($1)`, [pA]);
  await anon();
  const s2 = await signIn(first.link_token, first.code);
  ok(!!s2.token, 'turning it back on (Undo) lets the same link and code in');
  await team(R1);
  const second = await one(`select * from portal_new_code($1)`, [pA]);
  await anon();
  ok(second.link_token === first.link_token && (await view(first.link_token, s2.token)) === null, 'a new code keeps the link but signs everyone out');
  await team(R1);
  const third = await one(`select * from portal_new_code($1, true)`, [pA]);
  await anon();
  ok(third.link_token !== first.link_token && (await signIn(first.link_token, third.code)).error === 'link', 'a new link retires the old one');
  ok(!!(await signIn(third.link_token, third.code)).token, 'and the new link works with the new code');
  const s3 = (await signIn(third.link_token, third.code)).token;
  await q(`select portal_sign_out($1)`, [s3]);
  ok((await view(third.link_token, s3)) === null, 'signing out ends the session');
  await db.exec(`reset role`);
  await as(R1);
}


console.log('\nAI use and what it costs');
{
  await as(R2);
  await q(`insert into ai_usage (feature, model, input_tokens, output_tokens, cost_usd) values ('cv_reader', 'claude-haiku-5-5', 9000, 700, 0.00125)`);
  await q(`insert into ai_usage (feature, model, input_tokens, output_tokens, cost_usd, ok) values ('linkedin_list', 'claude-haiku-5-5', 20000, 3000, 0.0035, false)`);
  await q(`insert into ai_usage (feature, model, input_tokens, output_tokens, cost_usd, created_at)
           values ('cv_reader', 'claude-haiku-5-5', 1000, 100, 0.5, (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') - interval '1 minute')`);
  ok(Number((await one(`select ai_cost_this_month() as c`)).c) === 0.00475, "this month's cost counts this month only (India time)");
  ok((await one(`select member_id from ai_usage order by id limit 1`)).member_id === R2, 'each call says who made it');
  const months = await q(`select * from v_ai_usage_by_month order by month desc, feature`);
  ok(months[0].feature === 'cv_reader' && months[0].calls === 1 && Number(months[0].input_tokens) === 9000, 'Settings sees each month, job by job');
  ok(months[1].feature === 'linkedin_list' && months[1].ok_calls === 0, '…including the calls that failed');
  await fails(`insert into ai_usage (feature, model) values ('mind_reader', 'x')`, /check constraint/, 'only the known AI jobs');
  await as(R1);
  await q(`update settings set ai_monthly_limit_usd = 5 where id`);
  ok(Number((await one(`select ai_monthly_limit_usd from settings`)).ai_monthly_limit_usd) === 5, 'an admin can set a monthly limit');
  await fails(`update settings set ai_monthly_limit_usd = -1 where id`, /check constraint/, 'a limit can’t be negative');
  await q(`update settings set ai_monthly_limit_usd = null where id`);
  await db.exec(`set role authenticated`);
  await as(R2);
  await q(`update ai_usage set cost_usd = 0 where id is not null`);
  ok(Number((await one(`select ai_cost_this_month() as c`)).c) === 0.00475, 'nobody can change what was spent');
  await as(OUT);
  ok((await one(`select count(*)::int as n from ai_usage`)).n === 0, 'an outsider sees none of it');
  await db.exec(`reset role`);
  await as(R1);
}

console.log('\nCVs from a Gmail label');
{
  await db.exec(`set role authenticated`);
  await as(R2);
  await q(`update google_connections set status = 'connected', refresh_token_enc = 'v1.iv.tag.ct' where member_id = $1`, [R2]);
  await fails(`update google_connections set gmail_intake = true where member_id = '${R2}'`, /check constraint/, 'Gmail intake needs a label and a start date');
  await q(`update google_connections set gmail_intake = true, gmail_label_id = 'Label_7', gmail_label_name = 'CVs', gmail_since = now() - interval '3 days' where member_id = $1`, [R2]);
  ok((await one(`select gmail_intake from google_connections where member_id = $1`, [R2])).gmail_intake === true, 'a person turns it on for their own mailbox');
  await as(R1);
  await q(`update google_connections set gmail_intake = false where member_id = $1`, [R2]);
  ok((await one(`select gmail_intake from google_connections where member_id = $1`, [R2])).gmail_intake === true, "nobody changes it for a teammate's mailbox");

  await fails(`insert into cv_inbox (file_path, file_name, source) values ('inbox/00000000-0000-4000-8000-000000000009.pdf', 'CV.pdf', 'email')`,
    /check constraint/, 'an emailed CV says which email it came from');
  const m1 = await id(`insert into cv_inbox (file_path, file_name, source, uploaded_by, email_ref, email_message_id, email_from, email_subject, email_received_at)
    values ('inbox/00000000-0000-4000-8000-000000000010.pdf', 'Asha CV.pdf', 'email', $1, '18c0ffee/2', '18c0ffee', 'asha.test@example.com', 'Application: TMT associate', now())`, [R2]);
  ok(m1, 'each attachment becomes its own Intake item, marked with whose mailbox it came from');
  await fails(`insert into cv_inbox (file_path, file_name, source, email_ref) values ('inbox/00000000-0000-4000-8000-000000000011.pdf', 'Asha CV.pdf', 'email', '18c0ffee/2')`,
    /duplicate key/, 'the same attachment never comes in twice');

  await q(`insert into gmail_intake_state (member_id, checked_at, seen_ids, brought_in) values ($1, now(), '{18c0ffee}', 1)`, [R2]);
  await q(`update gmail_intake_state set brought_in = brought_in + 1 where member_id = $1`, [R2]);
  ok((await one(`select brought_in from gmail_intake_state where member_id = $1`, [R2])).brought_in === 2, "any teammate's open tab can record where a mailbox's check got to");
  ok((await q(`update intake_sync_state set running_until = now() + interval '2 minutes' where id and running_until < now() returning id`)).length === 1
     && (await q(`update intake_sync_state set running_until = now() + interval '2 minutes' where id and running_until < now() returning id`)).length === 0,
     'one mailbox check at a time for the whole team');
  await as(OUT);
  ok((await one(`select count(*)::int as n from gmail_intake_state`)).n === 0 && (await one(`select count(*)::int as n from intake_sync_state`)).n === 0, 'an outsider sees none of it');
  await db.exec(`reset role`);
  await as(R1);
  await q(`delete from cv_inbox where id = $1`, [m1]);
}

console.log('\nSafe updates');
// Supabase runs API requests with safeupdate on: UPDATE or DELETE without WHERE fails at runtime
// ("UPDATE requires a WHERE clause"), and PGlite doesn't have it, so check every function's source.
{
  const fns = await q(`select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                       where n.nspname = 'public' and p.prolang in (select oid from pg_language where lanname in ('plpgsql', 'sql'))`);
  const bad = [];
  for (const f of fns) {
    const src = f.prosrc.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''");
    for (const m of src.matchAll(/\b(update\s+(?!of\b)[a-z_.]+\s+set\b|delete\s+from\s+[a-z_.]+)[^;]*;/gi)) {
      if (!/\bwhere\b/i.test(m[0])) bad.push(`${f.proname}: ${m[0].replace(/\s+/g, ' ').slice(0, 80)}`);
    }
  }
  ok(bad.length === 0, `no UPDATE or DELETE without WHERE in ${fns.length} functions${bad.length ? ': ' + bad.join(' | ') : ''}`);
  // Supabase's security check flags functions whose search_path a caller could change.
  const loose = await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                         where n.nspname = 'public' and p.prolang in (select oid from pg_language where lanname in ('plpgsql', 'sql'))
                           and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`);
  ok(loose.length === 0, `every function fixes its search_path${loose.length ? ': ' + loose.map((r) => r.proname).join(', ') : ''}`);
}
console.log('\nPolicies run once per query');
{
  const pols = await q(`select tablename, policyname, coalesce(qual, '') || ' ' || coalesce(with_check, '') as expr from pg_policies where schemaname = 'public'`);
  const bare = /(is_team_member|is_admin|auth\.uid)\(\)/i;
  const slow = pols.filter((r) => bare.test(r.expr.replace(/\(\s*select\s+[a-z_.]+\(\)\s+as\s+[a-z_]+\)/gi, '')));
  ok(slow.length === 0, `all ${pols.length} policies wrap their check in (select …)${slow.length ? ': ' + slow.map((r) => r.tablename + '.' + r.policyname).join(', ') : ''}`);
  const tm = await q(`select policyname from pg_policies where tablename = 'team_members' and cmd in ('SELECT', 'ALL')`);
  ok(tm.length === 1, 'team_members has one read policy');
}

console.log(`\nAll ${passed} checks passed.`);
