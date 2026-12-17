-- AI use and what it costs, per firm. Each firm is its own Supabase project, so this table is that
-- firm's own AI bill, kept as it happens.
--
-- ai_usage            one row per call to the Claude API (the CV reader, the LinkedIn list reader): which
--                     job, which model, the tokens in and out, and the cost in US dollars at the price list
--                     the app had then (lib/ai/pricing.ts; null for a model it has no price for). Nothing
--                     from the CV or the page read is kept here: no names, no text.
-- ai_monthly_limit_usd  set by an admin in Settings. Once this month's cost (India time) reaches it, AI
--                     reading pauses until the 1st. Null: no limit.

create table ai_usage (
  id            bigint generated always as identity primary key,
  feature       text not null check (feature in ('cv_reader', 'linkedin_list')),
  model         text not null check (length(model) <= 80),
  input_tokens  int not null default 0 check (input_tokens >= 0),
  output_tokens int not null default 0 check (output_tokens >= 0),
  cost_usd      numeric(12, 6) check (cost_usd is null or cost_usd >= 0),
  ok            boolean not null default true,
  member_id     uuid references team_members (id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now()
);
create index ai_usage_created_idx on ai_usage (created_at desc);
create index ai_usage_member_idx  on ai_usage (member_id);

-- Everyone sees money (Khyati, 4 Nov). Rows are written by the app as calls happen and never changed.
alter table ai_usage enable row level security;
create policy team_read   on ai_usage for select to authenticated using ((select is_team_member()));
create policy team_insert on ai_usage for insert to authenticated with check ((select is_team_member()));

alter table settings add column ai_monthly_limit_usd numeric(8, 2)
  check (ai_monthly_limit_usd is null or ai_monthly_limit_usd >= 0);

-- The cost so far this calendar month, India time, in US dollars.
create or replace function ai_cost_this_month() returns numeric
language sql stable set search_path = public as $$
  select coalesce(sum(cost_usd), 0)
  from ai_usage
  where created_at >= (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')
$$;

-- Month by month and job by job, for Settings.
create view v_ai_usage_by_month with (security_invoker = on) as
select (date_trunc('month', u.created_at at time zone 'Asia/Kolkata'))::date as month,
       u.feature,
       count(*)::int                           as calls,
       (count(*) filter (where u.ok))::int     as ok_calls,
       sum(u.input_tokens)::bigint             as input_tokens,
       sum(u.output_tokens)::bigint            as output_tokens,
       coalesce(sum(u.cost_usd), 0)            as cost_usd,
       bool_or(u.cost_usd is null)             as some_unpriced
from ai_usage u
group by 1, 2;
