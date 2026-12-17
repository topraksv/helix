-- The two usage-counter definers pinned `search_path = public`, the only functions of ours that did not pin
-- an empty one (supabase/tests/definers.sql). Their bodies already name every relation by schema, and what
-- they call unqualified is pg_catalog's, which an empty path still searches first.
alter function definers.record_usage(jsonb) set search_path = '';
alter function definers.purge_usage_counters() set search_path = '';
