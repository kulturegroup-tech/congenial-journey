-- A pasted LinkedIn profile is kept 7 days, then its text is cleared (decided 6 Dec 2026).
--
-- The only reason to keep the text is checking a bad reading, and that need is over in days; the
-- text itself is personal data about people who may never have heard of the firm. So a paste now
-- lives in its inbox row (pasted_text), not as a file in storage, and clearing it is one scheduled
-- update inside the database. What the AI read from it (extracted) stays: it's what the team checked,
-- and a saved candidate's details live on the candidate anyway.

alter table cv_inbox
  alter column file_path drop not null,
  add column pasted_text text check (pasted_text is null or length(pasted_text) <= 60000),
  add column pasted_cleared_at timestamptz,
  add constraint cv_inbox_file_or_paste check (file_path is not null or source = 'linkedin_paste');

-- Clears the text of every paste older than 7 days. Returns how many it cleared.
create or replace function purge_pasted_profiles() returns int
language sql volatile set search_path = public as $$
  with cleared as (
    update cv_inbox
    set pasted_text = null, pasted_cleared_at = now()
    where source = 'linkedin_paste'
      and pasted_text is not null
      and created_at < now() - interval '7 days'
    returning 1
  )
  select count(*)::int from cleared
$$;
-- Only the scheduler runs it; nobody signed in to the app can.
revoke execute on function purge_pasted_profiles() from public, anon, authenticated;

-- Every night at 03:00 India time (21:30 UTC). Skipped where the scheduler isn't available
-- (the PGlite tests). Scheduling the same name again just replaces the job.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('purge-pasted-profiles', '30 21 * * *', $job$ select public.purge_pasted_profiles() $job$);
  end if;
end $$;
