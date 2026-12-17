-- CVs from a Gmail label (part 2 of the firms' ask, 5 Dec 2026).
--
-- A person who has connected Google (migration 16) can pick one of their own Gmail labels in Settings,
-- say "CVs" (a Gmail filter puts the careers emails there). Covaro then brings each PDF or Word file
-- attached to mail under that label into Intake, as its own item, where it's read and checked like any
-- CV. Only that person can turn it on for their mailbox, and only their label is looked at.
--
-- What is kept: the attachment (in the private candidate-files bucket, like any upload), and from the
-- email only who sent it, its subject and when it came, so the team can tell where a CV came from.
-- The email's text is never fetched, let alone kept.
--
-- It runs like Calendar sync: open Covaro tabs ask the server about once a minute, one run at a time for
-- the whole team (intake_sync_state). When nobody has Covaro open, nothing runs; the next run picks up
-- everything since the last one, because it looks back to where it got to (gmail_intake_state).

alter table google_connections
  add column gmail_intake     boolean not null default false,
  add column gmail_label_id   text check (gmail_label_id is null or length(gmail_label_id) <= 200),
  add column gmail_label_name text check (gmail_label_name is null or length(gmail_label_name) <= 200),
  -- Mail from this moment on (a few days before it was turned on) is brought in; nothing older.
  add column gmail_since      timestamptz,
  add constraint google_connections_gmail_label check (not gmail_intake or (gmail_label_id is not null and gmail_since is not null));

alter table cv_inbox
  -- "<Gmail message id>/<attachment part id>": one Intake item per attachment, never two.
  add column email_ref         text check (email_ref is null or length(email_ref) <= 300),
  add column email_message_id  text check (email_message_id is null or length(email_message_id) <= 100),
  add column email_thread_id   text check (email_thread_id is null or length(email_thread_id) <= 100),
  add column email_from        text check (email_from is null or length(email_from) <= 320),
  add column email_subject     text check (email_subject is null or length(email_subject) <= 300),
  add column email_received_at timestamptz,
  add constraint cv_inbox_email_needs_ref check (source <> 'email' or email_ref is not null) not valid;
create unique index cv_inbox_email_ref_key on cv_inbox (email_ref) where email_ref is not null;
create index cv_inbox_email_message_idx on cv_inbox (email_message_id) where email_message_id is not null;

-- Where each mailbox's check got to. Written by whichever tab runs the check, so the team can update it.
create table gmail_intake_state (
  member_id  uuid primary key references team_members (id) on delete cascade,
  checked_at timestamptz,
  -- Messages already looked at in the overlap window (no CV in them, or brought in), newest last.
  seen_ids   text[] not null default '{}' check (cardinality(seen_ids) <= 500),
  brought_in int not null default 0,
  last_error text check (last_error is null or length(last_error) <= 300),
  updated_at timestamptz not null default now()
);
create trigger gmail_intake_state_updated_at before update on gmail_intake_state for each row execute function set_updated_at();

alter table gmail_intake_state enable row level security;
create policy team_read   on gmail_intake_state for select to authenticated using ((select is_team_member()));
create policy team_insert on gmail_intake_state for insert to authenticated with check ((select is_team_member()));
create policy team_update on gmail_intake_state for update to authenticated using ((select is_team_member())) with check ((select is_team_member()));

-- One row: who is checking mailboxes right now, so two open tabs don't bring the same CV in twice.
create table intake_sync_state (
  id            boolean primary key default true check (id),
  running_until timestamptz not null default 'epoch',
  last_run_at   timestamptz
);
insert into intake_sync_state (id) values (true) on conflict do nothing;

alter table intake_sync_state enable row level security;
create policy team_read   on intake_sync_state for select to authenticated using ((select is_team_member()));
create policy team_update on intake_sync_state for update to authenticated using ((select is_team_member())) with check ((select is_team_member()));
