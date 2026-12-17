-- LinkedIn lists: the comments under a job post, or a page of search results, that a person copied on
-- LinkedIn and pasted into Covaro. Covaro never opens LinkedIn: the app reads what was pasted, shows
-- the people in it, and these functions answer "who is already here?" for the whole list at once, add
-- the ones the person ticks, and undo that add. Nothing pasted is kept: only the people added, with
-- their LinkedIn address, headline and what they wrote.

-- Who in a pasted list is already here. p_people, in list order:
--   [{ "name": text, "slug": text|null, "firm": text|null, "emails": [text], "phones": [text] }, ...]
-- One row per person and candidate they may be (a person with no match gets one row, candidate null):
--   same LinkedIn address, email or phone: the same person (matched_on says which);
--   otherwise exactly the same name, on someone with no LinkedIn address on file: maybe them
--   (matched_on 'name'; someone with a different LinkedIn address is a different person).
-- With p_mandate: whether they're already on it, whether its client would refuse their CV as a
-- duplicate (the cooling-off rule, check_duplicate), and whether they work at the client (on file, or
-- the firm in their headline is the client's name or one of its aliases).
create or replace function people_already_here(p_people jsonb, p_mandate uuid default null)
returns table (idx int, candidate_id uuid, full_name text, current_firm text, pqe_today numeric,
               owner_id uuid, last_called_at timestamptz, has_linkedin boolean, matched_on text,
               on_mandate boolean, blocked boolean, works_at_client boolean, deletion_requested boolean)
language sql stable set search_path = public as $$
  with p as materialized (
    select (e.ord - 1)::int as idx,
           nullif(lower(trim(e.v ->> 'slug')), '') as slug,
           lower(regexp_replace(trim(coalesce(e.v ->> 'name', '')), '\s+', ' ', 'g')) as name,
           lower(regexp_replace(trim(coalesce(e.v ->> 'firm', '')), '\s+', ' ', 'g')) as firm,
           array(select lower(trim(x))
                 from jsonb_array_elements_text(case when jsonb_typeof(e.v -> 'emails') = 'array' then e.v -> 'emails' else '[]'::jsonb end) x) as emails,
           array(select distinct n
                 from jsonb_array_elements_text(case when jsonb_typeof(e.v -> 'phones') = 'array' then e.v -> 'phones' else '[]'::jsonb end) x,
                      unnest(normalize_phones(x)) n) as phones
    from jsonb_array_elements(case when jsonb_typeof(p_people) = 'array' then p_people else '[]'::jsonb end) with ordinality e (v, ord)
  ),
  m as materialized (
    select cl.id as client_id, cl.firm_id, lower(f.name) as fname,
           array(select lower(a) from unnest(f.aliases) a) as faliases
    from mandates mm join clients cl on cl.id = mm.client_id join firms f on f.id = cl.firm_id
    where mm.id = p_mandate
  ),
  strong as (
    select p.idx, c.id as cid, 'linkedin'::text as why from p join candidates c on c.linkedin_slug = p.slug where p.slug is not null
    union
    select p.idx, e.candidate_id, 'email' from p join candidate_emails e on e.email = any (p.emails)
    union
    select p.idx, ph.candidate_id, 'phone' from p join candidate_phones ph on ph.phone = any (p.phones)
  ),
  weak as (
    select p.idx, c.id as cid, 'name'::text as why
    from p join candidates c on lower(regexp_replace(trim(c.full_name), '\s+', ' ', 'g')) = p.name
    where p.name <> '' and c.linkedin_slug is null
      and not exists (select 1 from strong s where s.idx = p.idx)
  ),
  hits as (
    select x.idx, x.cid, string_agg(x.why, ',' order by x.why) as why
    from (select * from strong union all select * from weak) x
    group by x.idx, x.cid
  )
  select p.idx, c.id, c.full_name, f.name, pqe_years(c.practice_start_date), c.owner_id, lc.called_at,
         c.linkedin_slug is not null, h.why,
         coalesce(exists (select 1 from pipeline_entries pe where pe.candidate_id = c.id and pe.mandate_id = p_mandate), false),
         coalesce(c.id is not null and exists (select 1 from m, check_duplicate(c.id, m.client_id) d where d.blocking), false),
         coalesce((select c.current_firm_id = m.firm_id or (p.firm <> '' and (p.firm = m.fname or p.firm = any (m.faliases))) from m), false),
         c.deletion_requested_at is not null
  from p
  left join hits h on h.idx = p.idx
  left join candidates c on c.id = h.cid
  left join firms f on f.id = c.current_firm_id
  left join lateral (
    select sc.called_at from screening_calls sc
    where sc.candidate_id = c.id and sc.status = 'done'
    order by sc.called_at desc nulls last limit 1
  ) lc on true
  order by p.idx, h.why is null, h.why = 'name', c.full_name
$$;

-- Adds the people someone ticked in a pasted list. p_people:
--   [{ "candidate_id": uuid|null, "name", "linkedin_url", "designation", "firm", "city",
--      "emails": [], "phones": [], "pqe_years": number|null, "note": text|null }, ...]
-- Someone given with candidate_id is already here: what's missing on them (LinkedIn address, role, firm,
-- city) is filled in, never overwritten; new phones and emails are added; the note goes under their
-- notes. Anyone else becomes a new candidate from LinkedIn outreach, owned by whoever adds them, put at
-- a firm only if that firm is already on file (a headline never creates a firm), with PQE only when
-- they said it themselves. With p_mandate, everyone goes on that mandate at Yet to speak.
-- Returns { "people": [{ "idx", "candidate_id", "created" }], "entries": [new pipeline entry ids] }.
create or replace function add_people_from_list(p_mandate uuid, p_people jsonb)
returns jsonb
language plpgsql set search_path = public as $$
declare
  x         record;
  v         jsonb;
  v_id      uuid;
  v_created boolean;
  v_name    text;
  v_url     text;
  v_role    text;
  v_firm    text;
  v_firm_id uuid;
  v_city    text;
  v_pqe     numeric;
  v_note    text;
  v_entry   uuid;
  v_people  jsonb := '[]';
  v_entries uuid[] := '{}';
  v_now     timestamptz := now();
begin
  if auth.uid() is null or not is_team_member() then raise exception 'Not allowed'; end if;
  if jsonb_typeof(p_people) is distinct from 'array' or jsonb_array_length(p_people) = 0 then raise exception 'Pick at least one person'; end if;
  if jsonb_array_length(p_people) > 300 then raise exception 'At most 300 people at a time'; end if;
  if p_mandate is not null and not exists (select 1 from mandates where id = p_mandate) then raise exception 'That mandate is no longer here'; end if;

  for x in select e.v, (e.ord - 1)::int as idx from jsonb_array_elements(p_people) with ordinality e (v, ord) loop
    v := x.v;
    v_created := false;
    v_name := nullif(left(regexp_replace(trim(coalesce(v ->> 'name', '')), '\s+', ' ', 'g'), 120), '');
    v_url  := nullif(trim(coalesce(v ->> 'linkedin_url', '')), '');
    if v_url !~ '^https://www\.linkedin\.com/in/[^/?#[:space:]]+$' then v_url := null; end if;
    v_role := nullif(left(regexp_replace(trim(coalesce(v ->> 'designation', '')), '\s+', ' ', 'g'), 120), '');
    v_firm := nullif(left(regexp_replace(trim(coalesce(v ->> 'firm', '')), '\s+', ' ', 'g'), 120), '');
    v_firm_id := case when v_firm is not null then resolve_firm(v_firm, false) end;
    v_city := nullif(left(regexp_replace(trim(coalesce(v ->> 'city', '')), '\s+', ' ', 'g'), 60), '');
    v_pqe  := case when jsonb_typeof(v -> 'pqe_years') = 'number' and (v ->> 'pqe_years')::numeric between 0 and 50
                   then round((v ->> 'pqe_years')::numeric, 1) end;
    v_note := nullif(left(trim(coalesce(v ->> 'note', '')), 2000), '');
    v_id   := nullif(v ->> 'candidate_id', '')::uuid;

    -- Someone may have added them since the list was read.
    if v_id is null and v_url is not null then
      select id into v_id from candidates where linkedin_slug = linkedin_slug(v_url);
    end if;

    if v_id is null then
      continue when v_name is null;
      insert into candidates (full_name, linkedin_url, designation, current_firm_id, current_firm_raw, current_city,
                              practice_start_date, pqe_recorded, source, owner_id, notes, notes_updated_at, notes_updated_by)
      values (v_name, v_url, v_role, v_firm_id, v_firm, v_city,
              case when v_pqe is not null then (today_ist() - make_interval(months => round(v_pqe * 12)::int))::date end,
              v_pqe::text, 'linkedin_outreach', auth.uid(),
              v_note, case when v_note is not null then v_now end, case when v_note is not null then auth.uid() end)
      returning id into v_id;
      v_created := true;
    else
      update candidates c set
        linkedin_url     = coalesce(c.linkedin_url,
                             case when v_url is not null and not exists (
                                    select 1 from candidates o where o.linkedin_slug = linkedin_slug(v_url) and o.id <> c.id)
                                  then v_url end),
        designation      = coalesce(c.designation, v_role),
        -- A firm only when none is on file at all.
        current_firm_raw = case when c.current_firm_id is null and c.current_firm_raw is null then v_firm else c.current_firm_raw end,
        current_firm_id  = case when c.current_firm_id is null and c.current_firm_raw is null then v_firm_id else c.current_firm_id end,
        current_city     = coalesce(c.current_city, v_city),
        notes            = case when v_note is null then c.notes else concat_ws(E'\n\n', nullif(c.notes, ''), v_note) end,
        notes_updated_at = case when v_note is null then c.notes_updated_at else v_now end,
        notes_updated_by = case when v_note is null then c.notes_updated_by else auth.uid() end
      where c.id = v_id;
      if not found then raise exception 'One of the people picked is no longer in the database. Paste the list again.'; end if;
    end if;

    insert into candidate_emails (candidate_id, email, source)
    select v_id, lower(trim(e)), 'candidate'
    from jsonb_array_elements_text(case when jsonb_typeof(v -> 'emails') = 'array' then v -> 'emails' else '[]'::jsonb end) e
    where lower(trim(e)) ~ '^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$'
    on conflict (email) do nothing;

    insert into candidate_phones (candidate_id, phone, raw, source)
    select v_id, n, left(ph, 60), 'candidate'
    from jsonb_array_elements_text(case when jsonb_typeof(v -> 'phones') = 'array' then v -> 'phones' else '[]'::jsonb end) ph,
         unnest(normalize_phones(ph)) n
    on conflict (phone) do nothing;

    if p_mandate is not null then
      insert into pipeline_entries (candidate_id, mandate_id, stage)
      values (v_id, p_mandate, 'mapped')
      on conflict (candidate_id, mandate_id) do nothing
      returning id into v_entry;
      if v_entry is not null then v_entries := v_entries || v_entry; end if;
    end if;
    v_people := v_people || jsonb_build_object('idx', x.idx, 'candidate_id', v_id, 'created', v_created);
  end loop;

  return jsonb_build_object('people', v_people, 'entries', to_jsonb(v_entries));
end $$;
revoke execute on function add_people_from_list(uuid, jsonb) from public, anon;

-- Undo of a list add, by whoever made it, within 15 minutes: their new entries come off the mandate
-- (undo_pipeline_adds' rules: still at Yet to speak, nothing shared), and the candidates the add created
-- are removed if nothing else has happened to them (no other mandate, call, file, share or Intake item).
-- Like undo_pipeline_adds, the only delete a recruiter can make, and only of their own last 15 minutes.
-- Returns how many entries and candidates were removed.
create or replace function undo_list_adds(p_entries uuid[], p_candidates uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_entries int := 0;
  v_people  int := 0;
begin
  if auth.uid() is null or not is_team_member() then raise exception 'Not allowed'; end if;
  if coalesce(array_length(p_entries, 1), 0) > 0 then
    v_entries := undo_pipeline_adds(p_entries);
  end if;
  delete from candidates c
  where c.id = any (coalesce(p_candidates, '{}'))
    and c.owner_id = auth.uid()
    and c.source = 'linkedin_outreach'
    and c.created_at > now() - interval '15 minutes'
    and not exists (select 1 from pipeline_entries pe where pe.candidate_id = c.id)
    and not exists (select 1 from screening_calls sc where sc.candidate_id = c.id)
    and not exists (select 1 from candidate_files cf where cf.candidate_id = c.id)
    and not exists (select 1 from cv_shares s where s.candidate_id = c.id)
    and not exists (select 1 from cv_inbox i where i.candidate_id = c.id);
  get diagnostics v_people = row_count;
  return v_entries + v_people;
end $$;
revoke execute on function undo_list_adds(uuid[], uuid[]) from public, anon;
