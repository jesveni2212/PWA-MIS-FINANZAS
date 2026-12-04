begin;

alter table public.accounts add column retired_at timestamptz;
create index accounts_retirement_due_idx on public.accounts(retired_at, space_id) where retired_at is not null;
alter table public.personal_transactions
  add column purged_source_label text,
  add column purged_destination_label text,
  add constraint personal_transactions_purged_source_check check (purged_source_label is null or source_account_id is null),
  add constraint personal_transactions_purged_destination_check check (purged_destination_label is null or destination_account_id is null);
alter table public.financial_reminders add column account_id uuid references public.accounts(id);
create index financial_reminders_account_idx on public.financial_reminders(account_id) where account_id is not null;

-- Retirement is RPC-only. Preserve all published insert fields and DELETE.
revoke insert on public.accounts from authenticated;
grant insert (id, space_id, name, currency, initial_balance, account_type, institution,
  opening_debt, account_number, credit_limit, statement_closing_day, payment_due_day,
  payment_account_id, benefit_card_profile_id, statement_closing_date, payment_due_date,
  created_at, updated_at) on public.accounts to authenticated;

-- The same space lock is used by RPCs, direct DML, recovery and cron.
-- Direct statements acquire it BEFORE PostgreSQL takes account row locks.
create function public.lock_personal_account_space(p_space_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from public.financial_spaces where id = p_space_id and kind = 'personal' for no key update;
end;
$$;
create function public.lock_personal_account_statement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null then perform public.lock_personal_transaction_space(); end if;
  return null;
end;
$$;
create trigger aaa_accounts_space_lock before insert or update or delete on public.accounts
for each statement execute function public.lock_personal_account_statement();
create trigger aaa_benefits_space_lock before insert or update or delete on public.personal_benefits
for each statement execute function public.lock_personal_account_statement();
create trigger aaa_reminders_space_lock before insert or update or delete on public.financial_reminders
for each statement execute function public.lock_personal_account_statement();
create trigger aaa_transactions_space_lock before insert or update or delete on public.personal_transactions
for each statement execute function public.lock_personal_account_statement();

create function public.assert_personal_accounts_active(p_space_id uuid, p_source uuid, p_destination uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.lock_personal_account_space(p_space_id);
  if exists (select 1 from public.accounts where space_id = p_space_id
    and id in (p_source, p_destination) and retired_at is not null) then
    -- 22023 is a definitive rollback understood by the published offline client.
    raise exception using errcode = '22023', message = 'Account is retired';
  end if;
end;
$$;

-- Minimal receipts outlive deletable snapshots (including void receipts).
create table public.personal_transaction_mutation_receipts (
  original_transaction_id uuid primary key,
  personal_space_id uuid not null,
  actor uuid not null,
  request_id uuid,
  replacement_transaction_id uuid,
  unique(actor, request_id)
);
alter table public.personal_transaction_mutation_receipts enable row level security;
revoke all on public.personal_transaction_mutation_receipts from public, anon, authenticated, service_role;
insert into public.personal_transaction_mutation_receipts
select original_transaction_id, personal_space_id, actor, request_id, replacement_transaction_id
from public.personal_transaction_audit;
create function public.keep_personal_mutation_receipt() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.personal_transaction_mutation_receipts
  values (new.original_transaction_id, new.personal_space_id, new.actor, new.request_id, new.replacement_transaction_id);
  return new;
end;
$$;
create trigger keep_personal_mutation_receipt after insert on public.personal_transaction_audit
for each row execute function public.keep_personal_mutation_receipt();

create function public.guard_personal_transaction_retirement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row public.personal_transactions;
begin
  -- Only the unexposed maintenance functions run without an authenticated UID.
  -- No client has DML privileges on this table; there is no client-settable bypass.
  if auth.uid() is null then return coalesce(new, old); end if;
  v_row := case when tg_op = 'DELETE' then old else new end;
  if tg_op <> 'INSERT' then
    if old.purged_source_label is not null or old.purged_destination_label is not null then
      raise exception using errcode = '22023', message = 'Movement has a purged account';
    end if;
    perform public.assert_personal_accounts_active(old.personal_space_id, old.source_account_id, old.destination_account_id);
  end if;
  perform public.assert_personal_accounts_active(v_row.personal_space_id, v_row.source_account_id, v_row.destination_account_id);
  return v_row;
end;
$$;
create trigger guard_personal_transaction_retirement before insert or update or delete on public.personal_transactions
for each row execute function public.guard_personal_transaction_retirement();

create function public.retire_personal_account(p_account_id uuid, p_expected_benefits integer default null)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_space uuid := public.lock_personal_transaction_space();
  v_account public.accounts;
  v_balance numeric;
  v_count integer;
begin
  select * into v_account from public.accounts where id = p_account_id and space_id = v_space for update;
  if not found then raise exception using errcode = '42501', message = 'Account ownership is required'; end if;
  if v_account.retired_at is not null then raise exception using errcode = '22023', message = 'Account is retired'; end if;
  select current_balance into strict v_balance from public.personal_account_balances where id = p_account_id;
  if v_balance <> 0 then raise exception using errcode = '23514', message = 'Account balance must be exactly zero'; end if;
  select count(*) into v_count from public.personal_benefits where account_id = p_account_id;
  if p_expected_benefits is distinct from v_count then return v_count; end if;
  delete from public.personal_benefits where account_id = p_account_id;
  delete from public.financial_reminders where account_id = p_account_id;
  update public.accounts set payment_account_id = null where payment_account_id = p_account_id;
  if exists (select 1 from public.personal_transactions where p_account_id in (source_account_id, destination_account_id)) then
    update public.accounts set retired_at = clock_timestamp(), payment_account_id = null where id = p_account_id;
  else
    delete from public.accounts where id = p_account_id;
  end if;
  return null;
end;
$$;

create or replace function public.delete_personal_credit_card(p_account_id uuid, p_expected_benefits integer default null)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare v_space uuid := public.lock_personal_transaction_space();
begin
  if not exists (select 1 from public.accounts where id = p_account_id and space_id = v_space and account_type = 'credit_card') then
    raise exception using errcode = '42501', message = 'Owned credit card is required';
  end if;
  return public.retire_personal_account(p_account_id, p_expected_benefits);
exception when check_violation then
  if sqlerrm = 'Account balance must be exactly zero' then
    raise exception using errcode = '23503', message = 'Credit card balance must be exactly zero';
  end if;
  raise;
end;
$$;

create function public.restore_personal_account(p_account_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_space uuid := public.lock_personal_transaction_space(); v_retired timestamptz;
begin
  select retired_at into v_retired from public.accounts where id = p_account_id and space_id = v_space for update;
  if not found then raise exception using errcode = '42501', message = 'Account ownership is required'; end if;
  if v_retired is null then return; end if;
  if clock_timestamp() >= v_retired + interval '720 hours' then
    raise exception using errcode = '22023', message = 'Account recovery period expired';
  end if;
  update public.accounts set retired_at = null where id = p_account_id;
end;
$$;

create function public.guard_account_retirement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_balance numeric;
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    select current_balance into v_balance from public.personal_account_balances where id = old.id;
    if old.retired_at is not null then raise exception using errcode = '22023', message = 'Account is retired'; end if;
    if v_balance <> 0 then raise exception using errcode = '23503', message = 'Account balance must be exactly zero'; end if;
    if exists (select 1 from public.personal_benefits where account_id = old.id) then
      raise exception using errcode = '23503', message = 'Benefit confirmation is required';
    end if;
    if exists (select 1 from public.personal_transactions where old.id in (source_account_id, destination_account_id)) then
      if old.account_type = 'credit_card' then
        raise exception using errcode = '23503', message = 'Benefit confirmation is required';
      end if;
      perform public.retire_personal_account(old.id, 0);
      return null; -- Published bank DELETE becomes a safe retirement.
    end if;
    delete from public.financial_reminders where account_id = old.id;
    update public.accounts set payment_account_id = null where payment_account_id = old.id;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.retired_at is not null then
    if new.retired_at is not null or (to_jsonb(new) - 'retired_at') is distinct from (to_jsonb(old) - 'retired_at') then
      raise exception using errcode = '22023', message = 'Account is retired';
    end if;
    if clock_timestamp() >= old.retired_at + interval '720 hours' then
      raise exception using errcode = '22023', message = 'Account recovery period expired';
    end if;
  end if;
  if new.payment_account_id is not null then
    perform public.assert_personal_accounts_active(new.space_id, new.payment_account_id);
  end if;
  return new;
end;
$$;
create trigger accounts_guard_retirement before insert or update or delete on public.accounts
for each row execute function public.guard_account_retirement();

-- Reminders have an explicit FK. Existing free-text reminders remain unlinked:
-- text alone cannot prove which account the owner intended, even for unique names.
create function public.guard_reminder_account() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_space uuid;
begin
  if new.account_id is null then return new; end if;
  v_space := public.lock_personal_transaction_space();
  if not exists (select 1 from public.accounts where id = new.account_id and space_id = v_space and account_type = 'credit_card') then
    raise exception using errcode = '42501', message = 'Account ownership is required';
  end if;
  perform public.assert_personal_accounts_active(v_space, new.account_id);
  return new;
end;
$$;
create trigger guard_reminder_account before insert or update on public.financial_reminders
for each row execute function public.guard_reminder_account();

create function public.guard_benefit_account_retirement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then perform public.assert_personal_accounts_active(old.personal_space_id, old.account_id); end if;
  perform public.assert_personal_accounts_active(new.personal_space_id, new.account_id);
  return new;
end;
$$;
create trigger guard_benefit_account_retirement before insert or update on public.personal_benefits
for each row execute function public.guard_benefit_account_retirement();

-- Read-only, private dry-run; no clock override clients could abuse.
create function public.list_personal_account_purge_candidates()
returns table(account_id uuid, space_id uuid, retired_at timestamptz, movement_count bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id, a.space_id, a.retired_at,
    (select count(*) from public.personal_transactions t where a.id in (t.source_account_id, t.destination_account_id))
  from public.accounts a where a.retired_at <= statement_timestamp() - interval '720 hours'
  order by a.space_id, a.id;
$$;
create function public.purge_retired_personal_accounts() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_space uuid; v_account public.accounts; v_count integer := 0; v_label text;
begin
  -- Cron has no auth context. Never expose this entry point to any API role.
  if auth.uid() is not null then raise exception using errcode = '42501', message = 'Maintenance context required'; end if;
  for v_space in select distinct c.space_id from public.list_personal_account_purge_candidates() c order by c.space_id loop
    perform public.lock_personal_account_space(v_space);
    for v_account in select * from public.accounts
      where space_id = v_space and retired_at <= clock_timestamp() - interval '720 hours' order by id for update loop
      -- Defensive check: abort rather than destroy a balance after unexpected SQL writes.
      if (select current_balance from public.personal_account_balances where id = v_account.id) <> 0 then
        raise exception using errcode = '23514', message = 'Retired account balance is not zero';
      end if;
      v_label := case when v_account.account_type = 'credit_card' then 'Tarjeta dada de baja' else 'Cuenta dada de baja' end;
      delete from public.personal_transaction_audit where personal_space_id = v_space
        and v_account.id::text in (movement->>'source_account_id', movement->>'destination_account_id');
      -- A retained movement's surviving side keeps its original type and amount.
      -- When the second side is purged later, it has no survivor and is deleted.
      delete from public.personal_transactions
      where (source_account_id = v_account.id and destination_account_id is null)
        or (destination_account_id = v_account.id and source_account_id is null);
      update public.personal_transactions set source_account_id = null, purged_source_label = v_label
        where source_account_id = v_account.id;
      update public.personal_transactions set destination_account_id = null, purged_destination_label = v_label
        where destination_account_id = v_account.id;
      delete from public.financial_reminders where account_id = v_account.id;
      delete from public.personal_benefits where account_id = v_account.id;
      delete from public.accounts where id = v_account.id;
      v_count := v_count + 1;
    end loop;
  end loop;
  return v_count;
end;
$$;
create or replace view public.personal_account_balances with (security_invoker = true) as
select
  a.id,
  a.space_id,
  a.account_type,
  a.institution,
  a.name,
  a.currency,
  case when a.account_type = 'credit_card'
    then a.opening_debt
      + coalesce(sum(case when t.operation_type = 'card_purchase' and t.source_account_id = a.id then t.amount
                          when t.operation_type = 'card_payment' and t.destination_account_id = a.id then -t.amount
                          else 0 end), 0)
    else a.initial_balance
      + coalesce(sum(case when t.operation_type = 'income' and t.destination_account_id = a.id then t.amount
                          when t.operation_type in ('expense', 'transfer', 'card_payment') and t.source_account_id = a.id then -t.amount
                          when t.operation_type = 'transfer' and t.destination_account_id = a.id then t.amount
                          else 0 end), 0)
  end as current_balance,
  a.account_number,
  a.credit_limit,
  a.statement_closing_day,
  a.payment_due_day,
  a.payment_account_id,
  a.statement_closing_date,
  a.payment_due_date,
  a.retired_at
from public.accounts a
left join public.personal_transactions t on a.id in (t.source_account_id, t.destination_account_id)
join public.financial_spaces s on s.id = a.space_id and s.kind = 'personal'
group by a.id;


create or replace function public.get_personal_ledger(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_personal_space_id uuid;
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
begin
  if (select auth.uid()) is null then
    raise exception using errcode = '42501', message = 'Authentication is required';
  end if;

  select financial_spaces.id
    into v_personal_space_id
  from public.financial_spaces
  join public.memberships
    on memberships.space_id = financial_spaces.id
  where financial_spaces.kind = 'personal'
    and financial_spaces.created_by = (select auth.uid())
    and memberships.profile_id = (select auth.uid())
    and memberships.role = 'owner';

  if v_personal_space_id is null then
    raise exception using errcode = '42501', message = 'Personal space ownership is required';
  end if;

  return jsonb_build_object(
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', balances.id,
        'space_id', balances.space_id,
        'account_type', balances.account_type,
        'institution', balances.institution,
        'name', balances.name,
        'currency', balances.currency,
        'current_balance', balances.current_balance,
        'retired_at', balances.retired_at,
        'account_number', balances.account_number,
        'credit_limit', balances.credit_limit,
        'statement_closing_day', balances.statement_closing_day,
        'payment_due_day', balances.payment_due_day,
        'payment_account_id', balances.payment_account_id,
        'statement_closing_date', balances.statement_closing_date,
        'payment_due_date', balances.payment_due_date
      ) order by balances.name)
      from public.personal_account_balances balances
      where balances.space_id = v_personal_space_id
    ), '[]'::jsonb),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', transactions.id,
        'client_operation_id', transactions.client_operation_id,
        'operation_type', transactions.operation_type,
        'source_account_id', transactions.source_account_id,
        'destination_account_id', transactions.destination_account_id,
        'purged_source_label', transactions.purged_source_label,
        'purged_destination_label', transactions.purged_destination_label,
        'amount', transactions.amount,
        'occurred_on', transactions.occurred_on,
        'category', transactions.category,
        'note', transactions.note,
        'merchant', transactions.merchant,
        'benefit_application', case when application.id is not null then jsonb_build_object(
          'benefit_id', application.benefit_id,
          'original_benefit_id', application.original_benefit_id,
          'eligible_purchase', application.eligible_purchase_amount,
          'estimated_rebate', application.estimated_rebate
        ) end,
        'items', coalesce(items.items, '[]'::jsonb)
      ) order by transactions.occurred_on desc, transactions.id desc)
      from (
        select *
        from public.personal_transactions
        where personal_space_id = v_personal_space_id
        order by occurred_on desc, id desc
        limit v_limit
      ) transactions
      left join public.personal_benefit_applications application on application.transaction_id = transactions.id
        and application.personal_space_id = v_personal_space_id
      left join lateral (
        select jsonb_agg(jsonb_build_object(
          'id', purchase_items.id,
          'transaction_id', purchase_items.transaction_id,
          'description', purchase_items.description,
          'quantity', purchase_items.quantity,
          'unit_price', purchase_items.unit_price
        ) order by purchase_items.id) as items
        from public.purchase_items
        where purchase_items.transaction_id = transactions.id
      ) items on true
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.record_personal_transaction(
  p_operation_type text,
  p_source_account_id uuid,
  p_destination_account_id uuid,
  p_amount numeric,
  p_occurred_on date,
  p_category text,
  p_note text,
  p_merchant text,
  p_items jsonb default '[]'::jsonb,
  p_client_operation_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_transaction_id uuid;
begin
  perform public.lock_personal_transaction_space();

  if p_client_operation_id is not null then
    select transaction_id into v_transaction_id
    from public.personal_transaction_operations
    where created_by = (select auth.uid()) and client_operation_id = p_client_operation_id;

    if found then
      return v_transaction_id;
    end if;
  end if;

  if p_amount in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) then
    raise exception using errcode = '22023', message = 'Invalid personal transaction';
  end if;

  perform public.assert_personal_accounts_active(public.lock_personal_transaction_space(), p_source_account_id, p_destination_account_id);

  return public.insert_personal_transaction(p_operation_type, p_source_account_id, p_destination_account_id,
    p_amount, p_occurred_on, p_category, p_note, p_merchant, p_items, p_client_operation_id);
end;
$$;

create or replace function public.edit_personal_transaction(
  p_transaction_id uuid,
  p_request_id uuid,
  p_operation_type text,
  p_source_account_id uuid,
  p_destination_account_id uuid,
  p_amount numeric,
  p_occurred_on date,
  p_category text,
  p_note text,
  p_merchant text,
  p_items jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_space_id uuid := public.lock_personal_transaction_space();
  v_original public.personal_transactions;
  v_audit public.personal_transaction_audit;
  v_receipt public.personal_transaction_mutation_receipts;
begin
  if p_request_id is null then
    raise exception using errcode = '22023', message = 'Edit request ID is required';
  end if;

  select * into v_receipt from public.personal_transaction_mutation_receipts
  where actor = auth.uid() and request_id = p_request_id and personal_space_id = v_space_id;
  if found then
    if v_receipt.original_transaction_id is distinct from p_transaction_id then
      raise exception using errcode = 'PT409', message = 'Edit request belongs to another movement';
    end if;
    return v_receipt.replacement_transaction_id;
  end if;

  select * into v_audit from public.personal_transaction_audit
  where actor = (select auth.uid()) and request_id = p_request_id and personal_space_id = v_space_id;
  if found then
    if v_audit.original_transaction_id <> p_transaction_id or p_transaction_id is null then
      raise exception using errcode = 'PT409', message = 'Edit request belongs to another movement';
    end if;
    return v_audit.replacement_transaction_id;
  end if;

  -- Lock replacement accounts before the movement and benefits, like an
  -- insert's account foreign keys. The insert still validates both accounts.
  perform a.id from public.accounts a
  where a.space_id = v_space_id and a.id in (p_source_account_id, p_destination_account_id)
  order by a.id for key share of a;
  v_original := public.lock_personal_transaction(p_transaction_id, v_space_id);

  -- The old application and the replacement's candidate benefits share the
  -- same ascending lock order used by the insert. Include inactive rules on
  -- the replacement card so a concurrent rule update cannot widen this set.
  perform b.id from public.personal_benefits b
  where b.personal_space_id = v_space_id
    and ((p_operation_type = 'card_purchase' and b.account_id = p_source_account_id)
      or exists (
        select 1 from public.personal_benefit_applications a
        where a.transaction_id = p_transaction_id and a.benefit_id = b.id
      ))
  order by b.id for update of b;

  v_audit := public.snapshot_personal_transaction(v_original, p_request_id);
  delete from public.personal_transactions where id = p_transaction_id;
  v_audit.replacement_transaction_id := public.record_personal_transaction(p_operation_type,
    p_source_account_id, p_destination_account_id, p_amount, p_occurred_on, p_category,
    p_note, p_merchant, p_items);
  insert into public.personal_transaction_audit select v_audit.*;
  return v_audit.replacement_transaction_id;
end;
$$;

create or replace function public.lock_personal_transaction(p_transaction_id uuid, p_space_id uuid)
returns public.personal_transactions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_original public.personal_transactions;
begin
  select t.* into v_original
  from public.personal_transactions t
  where t.id = p_transaction_id and t.personal_space_id = p_space_id and t.created_by = (select auth.uid())
  for update;

  if found then
    if v_original.purged_source_label is not null or v_original.purged_destination_label is not null then
      raise exception using errcode = '22023', message = 'Movement has a purged account';
    end if;
    perform public.assert_personal_accounts_active(p_space_id, v_original.source_account_id, v_original.destination_account_id);
    return v_original;
  end if;

  if exists (
    select 1 from public.personal_transaction_mutation_receipts
    where original_transaction_id = p_transaction_id and personal_space_id = p_space_id and actor = (select auth.uid())
  ) then
    raise exception using errcode = 'PT409', message = 'Movement already voided';
  end if;
  raise exception using errcode = '42501', message = 'Movement ownership is required';
end;
$$;

create or replace function public.require_personal_benefit_space(p_account_id uuid default null)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_space_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception using errcode = '42501', message = 'Authentication is required';
  end if;
  select s.id into v_space_id from public.financial_spaces s
  join public.memberships m on m.space_id = s.id
  where s.kind = 'personal' and s.created_by = (select auth.uid())
    and m.profile_id = (select auth.uid()) and m.role = 'owner';
  if v_space_id is null then
    raise exception using errcode = '42501', message = 'Personal space ownership is required';
  end if;
  if p_account_id is not null and not exists (
    select 1 from public.accounts where id = p_account_id and space_id = v_space_id
  ) then
    raise exception using errcode = '42501', message = 'Account ownership is required';
  end if;
  perform public.assert_personal_accounts_active(v_space_id, p_account_id);
  return v_space_id;
end;
$$;

drop function public.create_personal_reminder(text,text,numeric,text,text,jsonb,date,smallint,text);

create or replace function public.create_personal_reminder(
  p_name text,
  p_category text,
  p_amount numeric,
  p_currency text,
  p_recurrence_type text,
  p_recurrence_config jsonb,
  p_start_date date,
  p_notify_days_before smallint,
  p_timezone text,
  p_account_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_reminder_id uuid;
  v_due_on date;
begin
  if v_user_id is null then raise exception using errcode = '42501', message = 'Authentication is required'; end if;
  if nullif(trim(p_name), '') is null or p_start_date is null or p_recurrence_type not in ('weekly', 'monthly', 'annual', 'custom') then
    raise exception using errcode = '22023', message = 'Invalid personal reminder';
  end if;
  if p_amount is not null and p_amount < 0 then raise exception using errcode = '22023', message = 'Invalid reminder amount'; end if;
  if p_currency is not null and p_currency not in ('PYG', 'USD') then raise exception using errcode = '22023', message = 'Invalid reminder currency'; end if;
  if coalesce(p_notify_days_before, 1) not between 0 and 30 then raise exception using errcode = '22023', message = 'Invalid notification lead time'; end if;
  perform public.reminder_next_due_date(p_start_date, p_recurrence_type, p_recurrence_config);
  v_due_on := p_start_date;

  insert into public.financial_reminders(account_id, created_by, name, category, amount, currency, recurrence_type, recurrence_config, start_date, next_due_on, notify_days_before, timezone)
    values (p_account_id, v_user_id, trim(p_name), nullif(trim(p_category), ''), p_amount, p_currency, p_recurrence_type, p_recurrence_config, p_start_date, v_due_on, coalesce(p_notify_days_before, 1), coalesce(nullif(trim(p_timezone), ''), 'America/Asuncion'))
    returning id into v_reminder_id;
  insert into public.financial_reminder_occurrences(reminder_id, due_on) values (v_reminder_id, v_due_on);
  return v_reminder_id;
end;
$$;

create or replace function public.update_personal_reminder(
  p_reminder_id uuid,
  p_name text,
  p_category text,
  p_amount numeric,
  p_currency text,
  p_recurrence_type text,
  p_recurrence_config jsonb,
  p_start_date date,
  p_notify_days_before smallint,
  p_timezone text,
  p_active boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  perform public.lock_personal_transaction_space();
  if v_user_id is null then raise exception using errcode = '42501', message = 'Authentication is required'; end if;
  if nullif(trim(p_name), '') is null or p_start_date is null or p_recurrence_type not in ('weekly', 'monthly', 'annual', 'custom') then
    raise exception using errcode = '22023', message = 'Invalid personal reminder';
  end if;
  if p_amount is not null and p_amount < 0 or p_currency is not null and p_currency not in ('PYG', 'USD') then
    raise exception using errcode = '22023', message = 'Invalid reminder amount or currency';
  end if;
  if coalesce(p_notify_days_before, 1) not between 0 and 30 then raise exception using errcode = '22023', message = 'Invalid notification lead time'; end if;
  perform public.reminder_next_due_date(p_start_date, p_recurrence_type, p_recurrence_config);
  update public.financial_reminders
    set name = trim(p_name), category = nullif(trim(p_category), ''), amount = p_amount, currency = p_currency,
        recurrence_type = p_recurrence_type, recurrence_config = p_recurrence_config, start_date = p_start_date,
        next_due_on = p_start_date, notify_days_before = coalesce(p_notify_days_before, 1),
        timezone = coalesce(nullif(trim(p_timezone), ''), 'America/Asuncion'), active = coalesce(p_active, true), updated_at = timezone('utc', now())
    where id = p_reminder_id and created_by = v_user_id;
  if not found then raise exception using errcode = '42501', message = 'Reminder ownership is required'; end if;
  update public.financial_reminder_occurrences set due_on = p_start_date
    where reminder_id = p_reminder_id and status = 'pending';
end;
$$;

create or replace function public.resolve_personal_reminder_occurrence(p_occurrence_id uuid, p_status text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_occurrence public.financial_reminder_occurrences;
  v_reminder public.financial_reminders;
  v_next_id uuid;
  v_next_date date;
begin
  perform public.lock_personal_transaction_space();
  if v_user_id is null then raise exception using errcode = '42501', message = 'Authentication is required'; end if;
  if p_status not in ('paid', 'omitted') then raise exception using errcode = '22023', message = 'Invalid occurrence status'; end if;
  select o.* into v_occurrence
    from public.financial_reminder_occurrences o
    join public.financial_reminders r on r.id = o.reminder_id
    where o.id = p_occurrence_id and r.created_by = v_user_id;
  if not found then raise exception using errcode = '42501', message = 'Occurrence ownership is required'; end if;
  select r.* into v_reminder
    from public.financial_reminders r
    where r.id = v_occurrence.reminder_id and r.created_by = v_user_id;
  if not found then raise exception using errcode = '42501', message = 'Occurrence ownership is required'; end if;
  if v_occurrence.status <> 'pending' then
    select id into v_next_id from public.financial_reminder_occurrences where reminder_id = v_reminder.id and status = 'pending' and due_on > v_occurrence.due_on order by due_on limit 1;
    if v_next_id is null and v_reminder.active then
      v_next_date := public.reminder_next_due_date(v_occurrence.due_on, v_reminder.recurrence_type, v_reminder.recurrence_config);
      insert into public.financial_reminder_occurrences(reminder_id, due_on) values (v_reminder.id, v_next_date) on conflict (reminder_id, due_on) do nothing;
      select id into v_next_id from public.financial_reminder_occurrences where reminder_id = v_reminder.id and due_on = v_next_date;
    end if;
    return v_next_id;
  end if;
  update public.financial_reminder_occurrences set status = p_status, resolved_at = timezone('utc', now()) where id = p_occurrence_id;
  if not v_reminder.active then return null; end if;
  v_next_date := public.reminder_next_due_date(v_occurrence.due_on, v_reminder.recurrence_type, v_reminder.recurrence_config);
  insert into public.financial_reminder_occurrences(reminder_id, due_on) values (v_reminder.id, v_next_date) on conflict (reminder_id, due_on) do nothing;
  update public.financial_reminders set next_due_on = v_next_date, updated_at = timezone('utc', now()) where id = v_reminder.id;
  select id into v_next_id from public.financial_reminder_occurrences where reminder_id = v_reminder.id and due_on = v_next_date;
  return v_next_id;
end;
$$;

create or replace function public.postpone_personal_reminder_occurrence(p_occurrence_id uuid, p_next_due_on date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_reminder_id uuid;
  v_target_status text;
begin
  perform public.lock_personal_transaction_space();
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Authentication is required';
  end if;
  if p_next_due_on is null then
    raise exception using errcode = '22023', message = 'A due date is required';
  end if;

  -- Lock the owned reminder while checking the target date so two postponements
  -- cannot make the same reminder inconsistent at the same time.
  select o.reminder_id
    into v_reminder_id
    from public.financial_reminder_occurrences o
    join public.financial_reminders r on r.id = o.reminder_id
   where o.id = p_occurrence_id
     and o.status = 'pending'
     and r.created_by = v_user_id
   for update of o, r;

  if v_reminder_id is null then
    raise exception using errcode = '42501', message = 'Occurrence ownership is required';
  end if;

  select o.status
    into v_target_status
    from public.financial_reminder_occurrences o
   where o.reminder_id = v_reminder_id
     and o.due_on = p_next_due_on
     and o.id <> p_occurrence_id
   for update;

  if found then
    if v_target_status <> 'pending' then
      raise exception using errcode = '23505', message = 'Ya existe otra ocurrencia en la fecha seleccionada';
    end if;

    -- Keep the existing pending occurrence as the single source of truth and
    -- preserve the postponed occurrence in the history.
    update public.financial_reminder_occurrences
       set status = 'omitted', resolved_at = timezone('utc', now())
     where id = p_occurrence_id;
  else
    update public.financial_reminder_occurrences
       set due_on = p_next_due_on
     where id = p_occurrence_id;
  end if;

  update public.financial_reminders
     set next_due_on = p_next_due_on, updated_at = timezone('utc', now())
   where id = v_reminder_id
     and created_by = v_user_id;
end;
$$;

create or replace function public.delete_personal_reminder(p_reminder_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  perform public.lock_personal_transaction_space();
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Authentication is required';
  end if;

  delete from public.financial_reminders
   where id = p_reminder_id
     and created_by = v_user_id;

  if not found then
    raise exception using errcode = '42501', message = 'Reminder ownership is required';
  end if;
end;
$$;

-- Require membership even for direct account access.
alter policy accounts_select_own_personal_space on public.accounts using (exists (
  select 1 from public.financial_spaces s join public.memberships m on m.space_id=s.id
  where s.id=accounts.space_id and s.kind='personal' and s.created_by=auth.uid() and m.profile_id=auth.uid() and m.role='owner'));
alter policy accounts_insert_own_personal_space on public.accounts with check (exists (
  select 1 from public.financial_spaces s join public.memberships m on m.space_id=s.id
  where s.id=accounts.space_id and s.kind='personal' and s.created_by=auth.uid() and m.profile_id=auth.uid() and m.role='owner'));
alter policy accounts_update_own_personal_space on public.accounts using (exists (
  select 1 from public.financial_spaces s join public.memberships m on m.space_id=s.id
  where s.id=accounts.space_id and s.kind='personal' and s.created_by=auth.uid() and m.profile_id=auth.uid() and m.role='owner'));
alter policy accounts_delete_own_personal_space on public.accounts using (exists (
  select 1 from public.financial_spaces s join public.memberships m on m.space_id=s.id
  where s.id=accounts.space_id and s.kind='personal' and s.created_by=auth.uid() and m.profile_id=auth.uid() and m.role='owner'));

revoke all on function public.lock_personal_account_space(uuid) from public, anon, authenticated, service_role;

revoke all on function public.lock_personal_account_statement() from public, anon, authenticated, service_role;

revoke all on function public.assert_personal_accounts_active(uuid,uuid,uuid) from public, anon, authenticated, service_role;

revoke all on function public.keep_personal_mutation_receipt() from public, anon, authenticated, service_role;

revoke all on function public.guard_personal_transaction_retirement() from public, anon, authenticated, service_role;

revoke all on function public.retire_personal_account(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.retire_personal_account(uuid,integer) to authenticated;

revoke all on function public.delete_personal_credit_card(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.delete_personal_credit_card(uuid,integer) to authenticated;

revoke all on function public.restore_personal_account(uuid) from public, anon, authenticated, service_role;
grant execute on function public.restore_personal_account(uuid) to authenticated;

revoke all on function public.guard_account_retirement() from public, anon, authenticated, service_role;

revoke all on function public.guard_reminder_account() from public, anon, authenticated, service_role;

revoke all on function public.guard_benefit_account_retirement() from public, anon, authenticated, service_role;

revoke all on function public.list_personal_account_purge_candidates() from public, anon, authenticated, service_role;

revoke all on function public.purge_retired_personal_accounts() from public, anon, authenticated, service_role;

revoke all on function public.get_personal_ledger(integer) from public, anon, authenticated, service_role;
grant execute on function public.get_personal_ledger(integer) to authenticated;

revoke all on function public.record_personal_transaction(text,uuid,uuid,numeric,date,text,text,text,jsonb,uuid) from public, anon, authenticated, service_role;
grant execute on function public.record_personal_transaction(text,uuid,uuid,numeric,date,text,text,text,jsonb,uuid) to authenticated;

revoke all on function public.edit_personal_transaction(uuid,uuid,text,uuid,uuid,numeric,date,text,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.edit_personal_transaction(uuid,uuid,text,uuid,uuid,numeric,date,text,text,text,jsonb) to authenticated;

revoke all on function public.lock_personal_transaction(uuid,uuid) from public, anon, authenticated, service_role;

revoke all on function public.require_personal_benefit_space(uuid) from public, anon, authenticated, service_role;

revoke all on function public.create_personal_reminder(text,text,numeric,text,text,jsonb,date,smallint,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.create_personal_reminder(text,text,numeric,text,text,jsonb,date,smallint,text,uuid) to authenticated;

revoke all on function public.update_personal_reminder(uuid,text,text,numeric,text,text,jsonb,date,smallint,text,boolean),
  public.resolve_personal_reminder_occurrence(uuid,text), public.postpone_personal_reminder_occurrence(uuid,date),
  public.delete_personal_reminder(uuid) from public, anon, service_role;

-- Owner-approved daily irreversible purge; install no extensions implicitly.
do $$begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('maf-purge-retired-accounts', '20 4 * * *', 'select public.purge_retired_personal_accounts()');
  end if;
end$$;
notify pgrst, 'reload schema';
commit;
