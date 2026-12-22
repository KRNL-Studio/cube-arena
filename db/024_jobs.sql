-- Jobs: benchmark runs we play ourselves, asked for over MCP (/run/mcp) or on /run. Whoever asks picks a model and
-- an effort and nothing else.
--   house   the operator's: played on their own machine with the sign-in their Claude Code or Codex has.
--   funded  anyone's: played by our worker through OpenRouter on a key they approve there, with a spending limit.
-- waiting (for that approval) → queued → running → done or failed; or cancelled, or expired unapproved.
create table if not exists cube_arena.jobs (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  lane          text not null check (lane in ('house', 'funded')),
  status        text not null default 'waiting' check (status in ('waiting', 'queued', 'running', 'done', 'failed', 'cancelled', 'expired')),
  kind          text not null,
  model_id      text not null,
  effort        text,
  agent         text not null check (agent in ('claude', 'codex', 'api')),
  display_name  text not null,
  budget_usd    numeric,
  -- The approved OpenRouter key, sealed (AES-256-GCM; lib/arena/jobs.ts). Wiped when the job ends, however it ends.
  key_sealed    text,
  spent_usd     numeric,
  suite_id      uuid references cube_arena.suites (id) on delete set null,
  tries         int not null default 0,
  lease_until   timestamptz,
  queued_at     timestamptz,
  finished_at   timestamptz,
  note          text,
  ip_hash       text,
  constraint jobs_key_only_live check (key_sealed is null or status in ('queued', 'running'))
);
create index if not exists jobs_queue_idx on cube_arena.jobs (lane, status, queued_at);
create index if not exists jobs_ip_idx on cube_arena.jobs (ip_hash, created_at desc);
alter table cube_arena.jobs enable row level security;
grant select, insert, update on cube_arena.jobs to cube_app;
do $$ begin
  create policy cube_app_all on cube_arena.jobs for all to cube_app using (true) with check (true);
exception when duplicate_object then null; end $$;
