begin;

alter table public.accounts
  add column statement_closing_date date,
  add column payment_due_date date,
  add constraint accounts_card_cycle_dates_check check (
    (statement_closing_date is null and payment_due_date is null)
    or (
      account_type = 'credit_card'
      and statement_closing_date is not null and payment_due_date is not null
      and statement_closing_date >= date '0001-01-01' and payment_due_date <= date '9999-12-31'
      and payment_due_date > statement_closing_date
    )
  );

grant insert (statement_closing_date, payment_due_date),
      update (statement_closing_date, payment_due_date)
  on public.accounts to authenticated;

create function public.sync_account_card_cycle_dates()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.statement_closing_date is null and new.payment_due_date is null then
      return new;
    end if;
  elsif row(new.statement_closing_date, new.payment_due_date)
      is not distinct from row(old.statement_closing_date, old.payment_due_date) then
    -- A legacy client can still change the monthly cycle directly.
    if row(new.statement_closing_day, new.payment_due_day)
        is distinct from row(old.statement_closing_day, old.payment_due_day) then
      new.statement_closing_date := null;
      new.payment_due_date := null;
    end if;
    return new;
  end if;

  new.statement_closing_day := extract(day from new.statement_closing_date)::smallint;
  new.payment_due_day := extract(day from new.payment_due_date)::smallint;
  return new;
end;
$$;

revoke all on function public.sync_account_card_cycle_dates() from public, anon, authenticated, service_role;

create trigger accounts_sync_card_cycle_dates
  before insert or update of statement_closing_date, payment_due_date, statement_closing_day, payment_due_day
  on public.accounts for each row execute function public.sync_account_card_cycle_dates();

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
  a.payment_due_date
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

-- Use one MVCC snapshot of the active movements. Edits replace the original
-- movement and voids remove it; the audit table is deliberately excluded.
create function public.get_card_statement_amount(p_account_id uuid, p_closing_on date, p_today date)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select greatest(
    0.00,
    a.opening_debt
      + coalesce(sum(t.amount) filter (where t.operation_type = 'card_purchase'), 0)
      - coalesce(sum(t.amount) filter (where t.operation_type = 'card_payment'), 0)
  )::text
  from public.accounts a
  join public.financial_spaces s on s.id = a.space_id and s.kind = 'personal'
  join public.memberships m on m.space_id = s.id and m.profile_id = (select auth.uid()) and m.role = 'owner'
  left join public.personal_transactions t on t.personal_space_id = a.space_id and (
    (t.operation_type = 'card_purchase' and t.source_account_id = a.id and t.occurred_on <= p_closing_on)
    or (t.operation_type = 'card_payment' and t.destination_account_id = a.id and t.occurred_on <= p_today)
  )
  where a.id = p_account_id and a.account_type = 'credit_card'
    and s.created_by = (select auth.uid())
    and p_today = (statement_timestamp() at time zone 'America/Asuncion')::date
    and p_closing_on <= p_today
  group by a.id;
$$;

revoke all on function public.get_card_statement_amount(uuid, date, date) from public, anon, authenticated, service_role;
grant execute on function public.get_card_statement_amount(uuid, date, date) to authenticated;

commit;
