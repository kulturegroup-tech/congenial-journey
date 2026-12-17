-- Recall for everyone who works a mandate (decided by Priyanshi, 17 Dec 2026; Khyati to confirm).
--
-- 1. The mandate's owner gets a copy of every Recall alert. The alert itself still goes to whoever last
--    spoke to the candidate (Khyati, 4 Nov): they know the person. But the owner decides who goes on the
--    mandate, and before this an owner who hadn't made the calls never heard about any of it.
-- 2. "Not a fit" on a suggestion is remembered for the whole team (recall_dismissals), so the same
--    person doesn't keep coming back for the same mandate. It can be undone.
-- 3. A suggestion is done for everyone once the person is on the mandate, or marked not a fit.
-- 4. recall_board(): every open mandate's past candidates who fit, in one call, for the Recall page.
-- 5. Matching looks only at people who could fit (one of the mandate's practice areas on their profile,
--    or something they asked for): the same answers, about ten times faster on a full database.

create table recall_dismissals (
  mandate_id   uuid not null references mandates (id) on delete cascade,
  candidate_id uuid not null references candidates (id) on delete cascade,
  active       boolean not null default true,
  dismissed_by uuid references team_members (id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  primary key (mandate_id, candidate_id)
);
create index recall_dismissals_candidate_idx on recall_dismissals (candidate_id);
create index recall_dismissals_by_idx on recall_dismissals (dismissed_by);

-- Read by the team; changed only through set_recall_dismissal().
alter table recall_dismissals enable row level security;
create policy team_read on recall_dismissals for select to authenticated using ((select is_team_member()));

-- Re-engagement v3: v2's rules (migration 12), without anyone marked not a fit for this mandate, and
-- looking only at the people who could fit. Practice and "asked for the client's firm" are the only
-- ways to fit, and both need one of the mandate's areas on the profile or an interest tag.
create or replace function match_candidates_for_mandate(p_mandate uuid, p_limit int default 50)
returns table (candidate_id uuid, full_name text, score int, reasons text[], pqe_today numeric,
               last_recruiter_id uuid, last_called_at timestamptz)
language sql stable set search_path = public as $$
  with m as materialized (
    select m.*, cl.firm_id as client_firm_id, f.name as client_firm_name
    from mandates m join clients cl on cl.id = m.client_id join firms f on f.id = cl.firm_id
    where m.id = p_mandate
  ),
  pool as (
    select c.id from candidates c where c.practice_areas && (select m.practice_areas from m)
    union
    select t.candidate_id from interest_tags t
  ),
  scored as materialized (
    select c.id, c.full_name, c.owner_id, pqe_years(c.practice_start_date) as pqe,
      exists (select 1 from interest_tags t
              where t.candidate_id = c.id and t.firm_id = m.client_firm_id
                and (t.city is null or m.city is null or lower(t.city) = lower(m.city))) as wants_firm,
      (m.city is not null and (lower(coalesce(c.current_city, '')) = lower(m.city)
         or exists (select 1 from unnest(c.preferred_cities) x where lower(x) = lower(m.city))
         or exists (select 1 from interest_tags t where t.candidate_id = c.id and lower(t.city) = lower(m.city)))) as city_fit,
      coalesce(
        (select u.x from unnest(m.practice_areas) with ordinality u (x, n) where u.x = any (c.practice_areas) order by u.n limit 1),
        (select t.practice_area from interest_tags t where t.candidate_id = c.id and t.practice_area = any (m.practice_areas) limit 1)
      ) as m_practice,
      m.pqe_min, m.pqe_max, m.client_firm_name, m.city as m_city, m.client_id
    from pool
    join candidates c on c.id = pool.id
    cross join m
    where c.deletion_requested_at is null
      and c.current_firm_id is distinct from m.client_firm_id
      and not exists (select 1 from pipeline_entries pe where pe.candidate_id = c.id and pe.mandate_id = m.id)
      and not exists (select 1 from recall_dismissals d where d.mandate_id = m.id and d.candidate_id = c.id and d.active)
  ),
  fit as (
    select s.*,
      (s.m_practice is not null) as practice_fit,
      (s.pqe is not null and (s.pqe_min is not null or s.pqe_max is not null)
        and (s.pqe_min is null or s.pqe >= s.pqe_min - 0.5)
        and (s.pqe_max is null or s.pqe <= s.pqe_max + 0.5)) as pqe_fit,
      (s.pqe is not null and ((s.pqe_min is not null and s.pqe < s.pqe_min - 1.5)
        or (s.pqe_max is not null and s.pqe > s.pqe_max + 1.5))) as pqe_far
    from scored s
  )
  select f.id, f.full_name,
    (case when f.wants_firm then 5 else 0 end + case when f.practice_fit then 2 else 0 end
     + case when f.pqe_fit then 2 else 0 end + case when f.city_fit then 1 else 0 end)::int as score,
    array_remove(array[
      case when f.wants_firm   then 'Asked for ' || f.client_firm_name end,
      case when f.practice_fit then 'Practice: ' || f.m_practice end,
      case when f.pqe_fit      then 'PQE ' || f.pqe || ' today' end,
      case when f.city_fit     then 'City: ' || f.m_city end], null) as reasons,
    f.pqe,
    coalesce(lc.recruiter_id, f.owner_id),
    lc.called_at
  from fit f
  left join lateral (
    select sc.recruiter_id, sc.called_at from screening_calls sc
    where sc.candidate_id = f.id and sc.status = 'done'
    order by sc.called_at desc nulls last limit 1
  ) lc on true
  where (f.wants_firm or (f.practice_fit and f.pqe_fit and f.city_fit))
    and not f.pqe_far
    and not exists (select 1 from check_duplicate(f.id, f.client_id) d where d.blocking)
  order by score desc, lc.called_at desc nulls last
  limit p_limit
$$;

-- Each match goes to whoever last spoke to them (else their owner, else the mandate's owner, else an
-- admin), as before; the mandate's owner gets a copy too, saying who spoke to them last.
create or replace function notify_reengagement(p_mandate uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  r          record;
  m          mandates;
  v_client   text;
  v_admin    uuid;
  v_to       uuid;
  v_by       text;
  v_count    int := 0;
  v_inserted int;
begin
  select * into m from mandates where id = p_mandate;
  select display_name into v_client from clients where id = m.client_id;
  select id into v_admin from team_members where is_admin and active order by created_at limit 1;
  for r in select * from match_candidates_for_mandate(p_mandate, 25) loop
    v_to := coalesce(r.last_recruiter_id, m.owner_id, v_admin);
    if v_to is not null then
      insert into notifications (recipient_id, kind, title, body, mandate_id, candidate_id, dedupe_key)
      values (v_to, 'reengagement',
              format('%s may fit %s · %s', r.full_name, v_client, m.title),
              array_to_string(r.reasons, ' · '), p_mandate, r.candidate_id,
              format('reengage:%s:%s:%s', p_mandate, r.candidate_id, m.reopened_count))
      on conflict (dedupe_key) do nothing;
      get diagnostics v_inserted = row_count;
      v_count := v_count + v_inserted;
    end if;
    if m.owner_id is not null and m.owner_id is distinct from v_to then
      v_by := null;
      if r.last_called_at is not null then
        select split_part(full_name, ' ', 1) into v_by from team_members where id = r.last_recruiter_id;
      end if;
      insert into notifications (recipient_id, kind, title, body, mandate_id, candidate_id, dedupe_key)
      values (m.owner_id, 'reengagement',
              format('%s may fit %s · %s', r.full_name, v_client, m.title),
              array_to_string(r.reasons || case when v_by is not null then array[v_by || ' spoke to them last'] else '{}'::text[] end, ' · '),
              p_mandate, r.candidate_id,
              format('reengage:%s:%s:%s:owner', p_mandate, r.candidate_id, m.reopened_count))
      on conflict (dedupe_key) do nothing;
      get diagnostics v_inserted = row_count;
      v_count := v_count + v_inserted;
    end if;
  end loop;
  return v_count;
end $$;
revoke execute on function notify_reengagement(uuid) from public, anon, authenticated;

-- "Not a fit" for this mandate, for the whole team (p_not_a_fit false undoes it). Marking it also
-- clears everyone's alerts about that person for that mandate.
create or replace function set_recall_dismissal(p_mandate uuid, p_candidate uuid, p_not_a_fit boolean default true)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not is_team_member() then raise exception 'Not allowed'; end if;
  insert into recall_dismissals (mandate_id, candidate_id, active, dismissed_by)
  values (p_mandate, p_candidate, coalesce(p_not_a_fit, true), auth.uid())
  on conflict (mandate_id, candidate_id)
  do update set active = excluded.active, dismissed_by = excluded.dismissed_by, updated_at = now();
  if coalesce(p_not_a_fit, true) then
    update notifications set read_at = now()
    where kind = 'reengagement' and mandate_id = p_mandate and candidate_id = p_candidate and read_at is null;
  end if;
end $$;
revoke execute on function set_recall_dismissal(uuid, uuid, boolean) from public, anon;

-- Once someone is on a mandate, every alert about them for it is done, whoever it went to.
create or replace function pipeline_recall_done() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update notifications set read_at = now()
  where kind = 'reengagement' and mandate_id = new.mandate_id and candidate_id = new.candidate_id and read_at is null;
  return null;
end $$;
revoke execute on function pipeline_recall_done() from public, anon, authenticated;
create trigger pipeline_entries_recall_done after insert on pipeline_entries
  for each row execute function pipeline_recall_done();

-- Every open mandate's Recall at once, for the Recall page: one row per mandate and person.
create or replace function recall_board(p_per_mandate int default 20)
returns table (mandate_id uuid, title text, client text, city text, mandate_owner uuid,
               candidate_id uuid, full_name text, score int, reasons text[], pqe_today numeric,
               last_recruiter_id uuid, last_called_at timestamptz)
language sql stable set search_path = public as $$
  select m.id, m.title, cl.display_name, m.city, m.owner_id,
         r.candidate_id, r.full_name, r.score, r.reasons, r.pqe_today, r.last_recruiter_id, r.last_called_at
  from mandates m
  join clients cl on cl.id = m.client_id
  cross join lateral match_candidates_for_mandate(m.id, greatest(1, least(coalesce(p_per_mandate, 20), 50))) r
  where m.status = 'active'
  order by r.score desc, m.received_on desc
$$;
