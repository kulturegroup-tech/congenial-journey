-- LinkedIn capture, and which open roles someone fits.
--
-- Nothing in Covaro reads or automates LinkedIn. A person brings a profile in: LinkedIn's own
-- Save to PDF, dropped into the CV inbox (by hand, or handed over by the Covaro Clipper extension),
-- or the profile's text, copied and pasted. Either way it goes through the CV inbox like any CV:
-- the same AI reading, the same duplicate check, and a person clicks Add. A LinkedIn capture is
-- never filed as the person's CV: it isn't one, and it must never go to a client as one.

alter table cv_inbox
  add column source text not null default 'upload'
    check (source in ('upload', 'linkedin_pdf', 'linkedin_paste', 'email')),
  -- The LinkedIn address it came from, when known, always as https://www.linkedin.com/in/<slug>.
  add column profile_url text
    check (profile_url is null or profile_url ~ '^https://www\.linkedin\.com/in/[^/?#[:space:]]+$');

-- Which open roles someone fits, from what we know of them. For a CV or profile still in the inbox
-- (nobody saved yet) pass what was read; for a saved candidate pass p_candidate as well, and then the
-- roles they're already on and any whose client would refuse them as a duplicate are left out, and
-- what they asked for (interest tags, preferred cities) counts, as in match_candidates_for_mandate.
-- The same tests turned around: any of the role's practice areas, PQE within half a year of its
-- range (never more than a year and a half out), the city. Never their own firm.
create or replace function mandates_that_fit(
  p_practice_areas text[],
  p_practice_start date,
  p_city text,
  p_current_firm_id uuid default null,
  p_candidate uuid default null,
  p_limit int default 8)
returns table (mandate_id uuid, title text, client text, city text, pqe_min numeric, pqe_max numeric,
               score int, reasons text[], pqe_today numeric)
language sql stable set search_path = public as $$
  with p as (select pqe_years(p_practice_start) as pqe, lower(nullif(trim(p_city), '')) as city),
  scored as materialized (
    select m.id, m.title, cl.display_name as client, m.city, m.pqe_min, m.pqe_max, m.client_id,
      f.name as client_firm_name, p.pqe,
      (select u.x from unnest(m.practice_areas) with ordinality u (x, n)
       where u.x = any (coalesce(p_practice_areas, '{}'))
          or (p_candidate is not null and exists (select 1 from interest_tags t
                where t.candidate_id = p_candidate and t.practice_area = u.x))
       order by u.n limit 1) as m_practice,
      (m.city is not null and (p.city = lower(m.city)
         or (p_candidate is not null and (
              exists (select 1 from candidates c, unnest(c.preferred_cities) x where c.id = p_candidate and lower(x) = lower(m.city))
           or exists (select 1 from interest_tags t where t.candidate_id = p_candidate and lower(t.city) = lower(m.city)))))) as city_fit,
      (p_candidate is not null and exists (select 1 from interest_tags t
         where t.candidate_id = p_candidate and t.firm_id = cl.firm_id
           and (t.city is null or m.city is null or lower(t.city) = lower(m.city)))) as wants_firm
    from mandates m
    join clients cl on cl.id = m.client_id
    join firms f on f.id = cl.firm_id
    cross join p
    where m.status = 'active'
      and cl.firm_id is distinct from p_current_firm_id
      and (p_candidate is null or not exists (
            select 1 from pipeline_entries pe where pe.candidate_id = p_candidate and pe.mandate_id = m.id))
  ),
  fit as (
    select s.*,
      (s.pqe is not null and (s.pqe_min is not null or s.pqe_max is not null)
        and (s.pqe_min is null or s.pqe >= s.pqe_min - 0.5)
        and (s.pqe_max is null or s.pqe <= s.pqe_max + 0.5)) as pqe_fit,
      (s.pqe is not null and ((s.pqe_min is not null and s.pqe < s.pqe_min - 1.5)
        or (s.pqe_max is not null and s.pqe > s.pqe_max + 1.5))) as pqe_far,
      (s.pqe is null or (s.pqe_min is null and s.pqe_max is null)) as pqe_unknown
    from scored s
  )
  select f.id, f.title, f.client, f.city, f.pqe_min, f.pqe_max,
    (case when f.wants_firm then 5 else 0 end + case when f.m_practice is not null then 2 else 0 end
     + case when f.pqe_fit then 2 else 0 end + case when f.city_fit then 1 else 0 end)::int as score,
    array_remove(array[
      case when f.wants_firm           then 'Asked for ' || f.client_firm_name end,
      case when f.m_practice is not null then 'Practice: ' || f.m_practice end,
      case when f.pqe_fit              then 'PQE ' || f.pqe || ' today' end,
      case when f.city_fit             then 'City: ' || f.city end], null) as reasons,
    f.pqe
  from fit f
  where (f.wants_firm or (f.m_practice is not null and (f.pqe_fit or f.pqe_unknown)))
    and not f.pqe_far
    and (p_candidate is null or not exists (select 1 from check_duplicate(p_candidate, f.client_id) d where d.blocking))
  order by score desc, f.title
  limit greatest(1, least(coalesce(p_limit, 8), 50))
$$;
