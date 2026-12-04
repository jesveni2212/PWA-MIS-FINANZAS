do $$begin if not exists(select 1 from pg_roles where rolname = 'anon') then create role anon; end if; end$$;
do $$begin if not exists(select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if; end$$;
do $$begin if not exists(select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if; end$$;
create schema auth;
create schema storage;
create schema extensions;
create table auth.users (
  instance_id uuid, id uuid primary key, aud text, role text, email text,
  encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb,
  raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
  confirmation_token text, email_change text, email_change_token_new text, recovery_token text
);
create function auth.uid() returns uuid language sql stable as
$$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
grant usage on schema auth, storage, extensions to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql immutable as
$$select string_to_array(name, '/')$$;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

-- Minimal pgTAP-compatible assertions for running the checked-in suites
-- in disposable PostgreSQL without the pgTAP extension installed.
create function public.no_plan() returns text language sql as $$select ''::text$$;
create function public.plan(n int) returns text language sql as $$select '1..' || n$$;
create function public.finish() returns setof text language sql as $$select ''::text$$;
create function public.ok(value boolean, label text) returns text language sql as $$
  select case when value is true then 'ok - ' else 'not ok - ' end || label
$$;
create function public.is(actual anyelement, expected anyelement, label text) returns text language sql as $$
  select ok(actual is not distinct from expected, label) ||
    case when actual is distinct from expected then format(' [actual=%L expected=%L]', actual, expected) else '' end
$$;
create function public.lives_ok(query text, label text) returns text language plpgsql as $$
begin
  execute query;
  return ok(true, label);
exception when others then
  return ok(false, label) || format(' [%s %s]', sqlstate, sqlerrm);
end
$$;
create function public.throws_ok(query text, expected_state text, expected_message text, label text) returns text language plpgsql as $$
begin
  execute query;
  return ok(false, label) || ' [no exception]';
exception when others then
  if sqlstate = expected_state and (expected_message is null or sqlerrm = expected_message) then
    return ok(true, label);
  end if;
  return ok(false, label) || format(' [%s %s]', sqlstate, sqlerrm);
end
$$;

alter table storage.objects enable row level security;

create function public.isnt(actual anyelement, expected anyelement, label text) returns text language sql as
$$select ok(actual is distinct from expected, label)$$;
create function public.has_table(schema_name text, table_name text, label text) returns text language sql as
$$select ok(to_regclass(format('%I.%I', schema_name, table_name)) is not null, label)$$;
create function public.has_function(schema_name text, function_name text, args text[], label text) returns text language sql as
$$select ok(to_regprocedure(format('%I.%I(%s)', schema_name, function_name, array_to_string(args, ','))) is not null, label)$$;
create function public.has_column(schema_name text, table_name text, column_name text, label text) returns text language sql as
$$select ok(exists (select 1 from pg_attribute where attrelid = to_regclass(format('%I.%I', schema_name, table_name)) and attname = column_name and not attisdropped), label)$$;
create function public.col_is_unique(schema_name text, table_name text, columns text[], label text) returns text language sql as
$$select ok(exists (select 1 from pg_index i where i.indrelid = to_regclass(format('%I.%I', schema_name, table_name)) and i.indisunique
and (select array_agg(attname::text order by idx.ordinality) from unnest(i.indkey) with ordinality idx(attnum, ordinality)
join pg_attribute a on a.attrelid = i.indrelid and a.attnum = idx.attnum) = columns), label)$$;
