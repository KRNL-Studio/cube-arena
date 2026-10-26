-- Persistent: the operator's private suite (Fast's tests and cubes, no giving up). Its suites are created hidden,
-- so nothing about them reaches a public page.
alter table cube_arena.suites drop constraint if exists suites_kind_check;
alter table cube_arena.suites add constraint suites_kind_check check (kind in ('fast', 'thorough', 'persistent'));
