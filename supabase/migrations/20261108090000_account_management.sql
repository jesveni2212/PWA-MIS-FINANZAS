-- Account management: account number, card cycle data, linked payment account,
-- editing/deleting accounts and per-entity uniqueness instead of per-name.

alter table public.accounts
  add column if not exists account_number text
    check (account_number is null or length(trim(account_number)) > 0),
  add column if not exists credit_limit numeric(14, 2)
    check (credit_limit is null or credit_limit >= 0),
  add column if not exists statement_closing_day smallint
    check (statement_closing_day is null or statement_closing_day between 1 and 31),
  add column if not exists payment_due_day smallint
    check (payment_due_day is null or payment_due_day between 1 and 31),
  add column if not exists payment_account_id uuid
    references public.accounts (id) on delete set null;

-- "Visa" at two banks is legitimate: uniqueness is per type, entity, name and number.
alter table public.accounts drop constraint if exists accounts_space_id_name_key;
create unique index if not exists accounts_unique_identity_idx
  on public.accounts (space_id, account_type, lower(trim(institution)), lower(trim(name)), coalesce(lower(trim(account_number)), ''));

-- Foreign keys are checked without RLS, so a card could point at another user's
-- account. Enforce same space, bank type and same currency for the payment account.
create or replace function public.enforce_account_payment_account()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.payment_account_id is null then
    return new;
  end if;
  if new.account_type <> 'credit_card' or new.payment_account_id = new.id then
    raise exception using errcode = '23514', message = 'Invalid payment account';
  end if;
  if not exists (
    select 1 from public.accounts p
    where p.id = new.payment_account_id
      and p.space_id = new.space_id
      and p.account_type = 'bank'
      and p.currency = new.currency
  ) then
    raise exception using errcode = '23514', message = 'Invalid payment account';
  end if;
  return new;
end;
$$;

drop trigger if exists accounts_enforce_payment_account on public.accounts;
create trigger accounts_enforce_payment_account
  before insert or update of payment_account_id on public.accounts
  for each row execute function public.enforce_account_payment_account();

-- Currency, type and space stay immutable: movements depend on them.
grant update (name, institution, account_number, initial_balance, opening_debt, credit_limit,
              statement_closing_day, payment_due_day, payment_account_id, updated_at)
  on public.accounts to authenticated;
grant delete on public.accounts to authenticated;

drop policy if exists accounts_update_own_personal_space on public.accounts;
create policy accounts_update_own_personal_space
  on public.accounts for update to authenticated
  using (
    exists (
      select 1 from public.financial_spaces
      where financial_spaces.id = accounts.space_id
        and financial_spaces.kind = 'personal'
        and financial_spaces.created_by = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.financial_spaces
      where financial_spaces.id = accounts.space_id
        and financial_spaces.kind = 'personal'
        and financial_spaces.created_by = (select auth.uid())
    )
  );

-- Accounts with movements are protected by the transactions foreign keys (23503).
drop policy if exists accounts_delete_own_personal_space on public.accounts;
create policy accounts_delete_own_personal_space
  on public.accounts for delete to authenticated
  using (
    exists (
      select 1 from public.financial_spaces
      where financial_spaces.id = accounts.space_id
        and financial_spaces.kind = 'personal'
        and financial_spaces.created_by = (select auth.uid())
    )
  );

-- New columns are appended so the existing view definition stays compatible.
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
  a.payment_account_id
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
        'payment_account_id', balances.payment_account_id
      ) order by balances.name)
      from public.personal_account_balances balances
      where balances.space_id = v_personal_space_id
    ), '[]'::jsonb),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', transactions.id,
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

revoke all on function public.get_personal_ledger(integer) from public;
grant execute on function public.get_personal_ledger(integer) to authenticated;
