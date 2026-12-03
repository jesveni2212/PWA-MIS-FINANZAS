begin;

-- Keep operation IDs after a movement and its accounts are deleted.
lock table public.personal_transactions in share row exclusive mode;

create table public.personal_transaction_operations (
  created_by uuid not null,
  client_operation_id uuid not null,
  transaction_id uuid not null,
  primary key (created_by, client_operation_id)
);

alter table public.personal_transaction_operations enable row level security;
revoke all on public.personal_transaction_operations from public, anon, authenticated, service_role;

insert into public.personal_transaction_operations (created_by, client_operation_id, transaction_id)
select created_by, client_operation_id, id
from public.personal_transactions
where client_operation_id is not null;

-- The insert and its reservation commit together, including for inserts already
-- in flight when this migration starts. A reservation can never be overwritten.
create function public.reserve_personal_transaction_operation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.personal_transaction_operations (created_by, client_operation_id, transaction_id)
  values (new.created_by, new.client_operation_id, new.id);
  return new;
end;
$$;
revoke all on function public.reserve_personal_transaction_operation() from public, anon, authenticated, service_role;

create trigger reserve_personal_transaction_operation
  after insert on public.personal_transactions
  for each row when (new.client_operation_id is not null)
  execute function public.reserve_personal_transaction_operation();

create table public.personal_transaction_audit (
  original_transaction_id uuid primary key,
  personal_space_id uuid not null,
  actor uuid not null,
  voided_at timestamptz not null default clock_timestamp(),
  request_id uuid,
  replacement_transaction_id uuid,
  currency text not null,
  movement jsonb not null,
  items jsonb not null,
  benefit_applications jsonb not null,
  unique (actor, request_id),
  check ((request_id is null) = (replacement_transaction_id is null))
);

alter table public.personal_transaction_audit enable row level security;
revoke all on public.personal_transaction_audit from public, anon, authenticated, service_role;
grant select on public.personal_transaction_audit to authenticated;

create policy personal_transaction_audit_read_owner
  on public.personal_transaction_audit for select to authenticated
  using (
    actor = (select auth.uid())
    and exists (
      select 1
      from public.financial_spaces s
      join public.memberships m on m.space_id = s.id
      where s.id = personal_transaction_audit.personal_space_id
        and s.kind = 'personal' and s.created_by = (select auth.uid())
        and m.profile_id = (select auth.uid()) and m.role = 'owner'
    )
  );

-- Serialize movement writers in one space before taking any movement or benefit
-- locks. NO KEY UPDATE is compatible with foreign keys referencing the space.
create function public.lock_personal_transaction_space()
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_space_id uuid;
begin
  select s.id into v_space_id
  from public.financial_spaces s
  join public.memberships m on m.space_id = s.id
  where s.kind = 'personal' and s.created_by = (select auth.uid())
    and m.profile_id = (select auth.uid()) and m.role = 'owner'
  for no key update of s;

  if v_space_id is null then
    raise exception using errcode = '42501', message = 'Personal space ownership is required';
  end if;
  return v_space_id;
end;
$$;
revoke all on function public.lock_personal_transaction_space() from public, anon, authenticated, service_role;

-- Reuse the deployed validation, item insertion and benefit calculation.
alter function public.record_personal_transaction(text, uuid, uuid, numeric, date, text, text, text, jsonb, uuid)
  rename to insert_personal_transaction;

revoke all on function public.insert_personal_transaction(text, uuid, uuid, numeric, date, text, text, text, jsonb, uuid)
  from public, anon, authenticated, service_role;

create function public.record_personal_transaction(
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

  return public.insert_personal_transaction(p_operation_type, p_source_account_id, p_destination_account_id,
    p_amount, p_occurred_on, p_category, p_note, p_merchant, p_items, p_client_operation_id);
end;
$$;

create function public.get_personal_transaction_operation(p_client_operation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.lock_personal_transaction_space();
  return (
    select transaction_id
    from public.personal_transaction_operations
    where created_by = (select auth.uid()) and client_operation_id = p_client_operation_id
  );
end;
$$;

create function public.lock_personal_transaction(p_transaction_id uuid, p_space_id uuid)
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
    return v_original;
  end if;

  if exists (
    select 1 from public.personal_transaction_audit
    where original_transaction_id = p_transaction_id and personal_space_id = p_space_id and actor = (select auth.uid())
  ) then
    raise exception using errcode = 'PT409', message = 'Movement already voided';
  end if;
  raise exception using errcode = '42501', message = 'Movement ownership is required';
end;
$$;
revoke all on function public.lock_personal_transaction(uuid, uuid) from public, anon, authenticated, service_role;

create function public.snapshot_personal_transaction(
  p_original public.personal_transactions,
  p_request_id uuid
)
returns public.personal_transaction_audit
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_audit public.personal_transaction_audit;
begin
  v_audit.original_transaction_id := p_original.id;
  v_audit.personal_space_id := p_original.personal_space_id;
  v_audit.actor := (select auth.uid());
  v_audit.voided_at := clock_timestamp();
  v_audit.request_id := p_request_id;
  v_audit.movement := to_jsonb(p_original);
  select currency into v_audit.currency from public.accounts
  where id = coalesce(p_original.source_account_id, p_original.destination_account_id);
  select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]'::jsonb) into v_audit.items
  from public.purchase_items i where i.transaction_id = p_original.id;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.id), '[]'::jsonb) into v_audit.benefit_applications
  from public.personal_benefit_applications a where a.transaction_id = p_original.id;
  return v_audit;
end;
$$;
revoke all on function public.snapshot_personal_transaction(public.personal_transactions, uuid)
  from public, anon, authenticated, service_role;

create function public.void_personal_transaction(p_transaction_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_space_id uuid := public.lock_personal_transaction_space();
  v_original public.personal_transactions := public.lock_personal_transaction(p_transaction_id, v_space_id);
  v_audit public.personal_transaction_audit;
begin
  perform b.id from public.personal_benefits b
  join public.personal_benefit_applications a on a.benefit_id = b.id
  where a.transaction_id = p_transaction_id
  order by b.id for update of b;

  v_audit := public.snapshot_personal_transaction(v_original, null);
  insert into public.personal_transaction_audit select v_audit.*;
  delete from public.personal_transactions where id = p_transaction_id;
  return p_transaction_id;
end;
$$;

create function public.edit_personal_transaction(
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
begin
  if p_request_id is null then
    raise exception using errcode = '22023', message = 'Edit request ID is required';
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

revoke all on function public.record_personal_transaction(text, uuid, uuid, numeric, date, text, text, text, jsonb, uuid),
  public.get_personal_transaction_operation(uuid), public.void_personal_transaction(uuid),
  public.edit_personal_transaction(uuid, uuid, text, uuid, uuid, numeric, date, text, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.record_personal_transaction(text, uuid, uuid, numeric, date, text, text, text, jsonb, uuid),
  public.get_personal_transaction_operation(uuid), public.void_personal_transaction(uuid),
  public.edit_personal_transaction(uuid, uuid, text, uuid, uuid, numeric, date, text, text, text, jsonb)
  to authenticated;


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
        'account_number', balances.account_number,
        'credit_limit', balances.credit_limit,
        'statement_closing_day', balances.statement_closing_day,
        'payment_due_day', balances.payment_due_day,
        'payment_account_id', balances.payment_account_id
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
        'amount', transactions.amount,
        'occurred_on', transactions.occurred_on,
        'category', transactions.category,
        'note', transactions.note,
        'merchant', transactions.merchant,
        'items', coalesce(items.items, '[]'::jsonb)
      ) order by transactions.occurred_on desc, transactions.id desc)
      from (
        select *
        from public.personal_transactions
        where personal_space_id = v_personal_space_id
        order by occurred_on desc, id desc
        limit v_limit
      ) transactions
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

revoke all on function public.get_personal_ledger(integer) from public, anon;
grant execute on function public.get_personal_ledger(integer) to authenticated;

commit;
