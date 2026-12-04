begin;

-- Old clients omit this field; their existing and newly created rules use the full validity.
alter table public.personal_benefits
  add column cap_period text not null default 'validity'
    check (cap_period in ('monthly', 'validity'));

-- Keep the original identifier and the calculated amounts when a promotion
-- is deleted, including when its purchase was made on a different card.
alter table public.personal_benefit_applications add column original_benefit_id uuid;
update public.personal_benefit_applications set original_benefit_id = benefit_id;
alter table public.personal_benefit_applications
  alter column original_benefit_id set not null,
  alter column benefit_id drop not null,
  drop constraint personal_benefit_applications_benefit_id_fkey,
  add constraint personal_benefit_applications_benefit_id_fkey
    foreign key (benefit_id) references public.personal_benefits(id) on delete set null,
  add constraint personal_benefit_applications_original_benefit_check
    check (benefit_id is null or benefit_id = original_benefit_id);

-- Transaction RLS verifies personal-space ownership even after the rule is gone.
alter policy personal_benefit_applications_read_owner on public.personal_benefit_applications
  using (exists (
    select 1 from public.personal_transactions t
    where t.id = personal_benefit_applications.transaction_id
      and t.personal_space_id = personal_benefit_applications.personal_space_id
  ));

-- The account FK keeps blocking a direct DELETE while any rule belongs to it.
-- A null expected count only previews the deletion. Return the current count
-- when it differs, so the client can ask for an updated confirmation.
create function public.delete_personal_credit_card(p_account_id uuid, p_expected_benefits integer default null)
returns integer language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_space_id uuid := public.lock_personal_transaction_space();
  v_count integer;
begin
  perform 1 from public.accounts
  where id = p_account_id and space_id = v_space_id and account_type = 'credit_card'
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'Owned credit card is required';
  end if;
  if exists (select 1 from public.personal_transactions
    where source_account_id = p_account_id or destination_account_id = p_account_id) then
    raise exception using errcode = '23503', message = 'Credit card still has movements';
  end if;

  select count(*) into v_count from public.personal_benefits
  where account_id = p_account_id and personal_space_id = v_space_id;
  if p_expected_benefits is distinct from v_count then
    return v_count;
  end if;

  delete from public.personal_benefits where account_id = p_account_id and personal_space_id = v_space_id;
  delete from public.accounts where id = p_account_id and space_id = v_space_id;
  return null;
end;
$$;

revoke all on function public.delete_personal_credit_card(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.delete_personal_credit_card(uuid, integer) to authenticated;

-- The listing and insert use the same window and exact numeric sums.
create function public.personal_benefit_usage(p_benefit public.personal_benefits, p_on date)
returns table(purchase numeric, rebate numeric)
language sql stable
set search_path = public, pg_temp
as $$
  select coalesce(sum(ap.eligible_purchase_amount), 0), coalesce(sum(ap.estimated_rebate), 0)
  from public.personal_benefit_applications ap
  join public.personal_transactions t on t.id = ap.transaction_id and t.personal_space_id = ap.personal_space_id
  join public.accounts a on a.id = t.source_account_id and a.space_id = t.personal_space_id
  where ap.benefit_id = p_benefit.id and ap.personal_space_id = p_benefit.personal_space_id
    and a.currency = p_benefit.currency
    and t.occurred_on between p_benefit.valid_from and p_benefit.valid_until
    and (p_benefit.cap_period = 'validity'
      or (t.occurred_on >= date_trunc('month', p_on)::date
        and t.occurred_on < (date_trunc('month', p_on) + interval '1 month')::date));
$$;

revoke all on function public.personal_benefit_usage(public.personal_benefits, date) from public, anon, authenticated, service_role;

-- Keep the existing parameter names and defaults for older clients, but only
-- expose one signature per RPC to avoid ambiguous PostgREST resolution.
drop function public.create_personal_benefit(
  uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[]
);
drop function public.update_personal_benefit(
  uuid, uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[]
);

create function public.create_personal_benefit(
  p_account_id uuid, p_merchant_name text, p_aliases text[], p_weekdays smallint[],
  p_valid_from date, p_valid_until date, p_rate_bps integer, p_purchase_cap numeric,
  p_currency text, p_channel text, p_conditions text, p_source_url text,
  p_status text default 'draft', p_payment_methods text[] default null, p_cap_period text default null
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  perform public.lock_personal_transaction_space();
  v_id := public.save_personal_benefit(null, p_account_id, p_merchant_name, p_aliases, p_weekdays,
    p_valid_from, p_valid_until, p_rate_bps, p_purchase_cap, p_currency, p_channel, p_conditions, p_source_url, p_status);
  -- Reuse the setter's validation. Any failure rolls back the save and its
  -- merchant catalog changes with the same RPC transaction.
  if p_payment_methods is not null then
    perform public.set_personal_benefit_payment_methods(v_id, p_payment_methods);
  end if;
  if p_cap_period is not null then
    update public.personal_benefits set cap_period = p_cap_period where id = v_id;
  end if;
  return v_id;
end;
$$;

create function public.update_personal_benefit(
  p_benefit_id uuid, p_account_id uuid, p_merchant_name text, p_aliases text[], p_weekdays smallint[],
  p_valid_from date, p_valid_until date, p_rate_bps integer, p_purchase_cap numeric,
  p_currency text, p_channel text, p_conditions text, p_source_url text, p_status text,
  p_payment_methods text[] default null, p_cap_period text default null
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform public.lock_personal_transaction_space();
  perform public.require_personal_benefit_space(p_account_id);
  if p_benefit_id is null then
    raise exception using errcode = '42501', message = 'Benefit ownership is required';
  end if;
  perform public.save_personal_benefit(p_benefit_id, p_account_id, p_merchant_name, p_aliases, p_weekdays,
    p_valid_from, p_valid_until, p_rate_bps, p_purchase_cap, p_currency, p_channel, p_conditions, p_source_url, p_status);
  if p_payment_methods is not null then
    perform public.set_personal_benefit_payment_methods(p_benefit_id, p_payment_methods);
  end if;
  if p_cap_period is not null then
    update public.personal_benefits set cap_period = p_cap_period where id = p_benefit_id;
  end if;
end;
$$;

create or replace function public.duplicate_personal_benefit(p_benefit_id uuid, p_valid_from date, p_valid_until date)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_space_id uuid;
  v_benefit public.personal_benefits%rowtype;
  v_id uuid;
begin
  v_space_id := public.lock_personal_transaction_space();
  select * into v_benefit from public.personal_benefits where id = p_benefit_id and personal_space_id = v_space_id;
  if not found then
    raise exception using errcode = '42501', message = 'Benefit ownership is required';
  end if;
  if v_benefit.recurrence <> 'monthly' then
    raise exception using errcode = '22023', message = 'Only monthly benefits can be duplicated';
  end if;
  v_id := public.create_personal_benefit(v_benefit.account_id, v_benefit.merchant_name, v_benefit.merchant_aliases,
    v_benefit.weekdays, p_valid_from, p_valid_until, v_benefit.rate_bps, v_benefit.purchase_cap,
    v_benefit.currency, v_benefit.channel, v_benefit.conditions, v_benefit.source_url, 'draft', v_benefit.payment_methods,
    v_benefit.cap_period);
  update public.personal_benefits set source_checked_at = v_benefit.source_checked_at where id = v_id;
  return v_id;
end;
$$;

revoke all on function public.create_personal_benefit(
  uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[], text
) from public, anon, authenticated, service_role;
revoke all on function public.update_personal_benefit(
  uuid, uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[], text
) from public, anon, authenticated, service_role;

grant execute on function public.create_personal_benefit(
  uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[], text
) to authenticated;
grant execute on function public.update_personal_benefit(
  uuid, uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[], text
) to authenticated;

create or replace function public.get_personal_benefits(p_period_start date default date_trunc('month', current_date)::date)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_space_id uuid; v_month_start date; v_month_end date;
begin
  v_space_id := public.require_personal_benefit_space();
  if p_period_start is null or not isfinite(p_period_start) then
    raise exception using errcode = '22023', message = 'Invalid benefit period';
  end if;
  v_month_start := date_trunc('month', p_period_start)::date;
  v_month_end := (v_month_start + interval '1 month' - interval '1 day')::date;
  return jsonb_build_object('benefits', coalesce((
    select jsonb_agg(to_jsonb(b) || jsonb_build_object(
      'account_label', a.institution || ' · ' || a.name,
      'benefit_type', 'rebate', 'used_purchase', used.purchase, 'used_rebate', used.rebate,
      'remaining_purchase', greatest(0, b.purchase_cap - used.purchase),
      'remaining_rebate', greatest(0, b.rebate_cap - used.rebate)
    ) order by b.valid_from, b.merchant_name, b.id)
    from public.personal_benefits b join public.accounts a on a.id = b.account_id and a.space_id = v_space_id
    cross join lateral public.personal_benefit_usage(b, v_month_start) used
    where b.personal_space_id = v_space_id and b.status in ('active', 'draft', 'expired', 'disabled')
      and b.valid_from <= v_month_end and b.valid_until >= v_month_start
  ), '[]'::jsonb));
end;
$$;

create or replace function public.insert_personal_transaction(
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
declare
  v_personal_space_id uuid;
  v_source_space_id uuid;
  v_destination_space_id uuid;
  v_source_account_type text;
  v_destination_account_type text;
  v_source_currency text;
  v_destination_currency text;
  v_transaction_id uuid;
  v_item jsonb;
  v_description text;
  v_quantity numeric;
  v_unit_price numeric;
  v_candidate public.personal_benefits%rowtype;
  v_benefit public.personal_benefits%rowtype;
  v_match_count integer := 0;
  v_used_purchase numeric;
  v_used_rebate numeric;
  v_purchase_remaining numeric;
  v_rebate_remaining numeric;
  v_eligible_purchase numeric;
  v_estimated_rebate numeric;
begin
  if (select auth.uid()) is null then
    raise exception using errcode = '42501', message = 'Authentication is required';
  end if;

  if p_operation_type is null
    or p_operation_type not in ('income', 'expense', 'card_purchase', 'transfer', 'card_payment')
    or p_amount is null
    or p_amount <= 0
    or p_occurred_on is null then
    raise exception using errcode = '22023', message = 'Invalid personal transaction';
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

  if p_source_account_id is not null then
    select accounts.space_id, accounts.account_type, accounts.currency
      into v_source_space_id, v_source_account_type, v_source_currency
    from public.accounts
    join public.financial_spaces
      on financial_spaces.id = accounts.space_id
    join public.memberships
      on memberships.space_id = financial_spaces.id
    where accounts.id = p_source_account_id
      and financial_spaces.id = v_personal_space_id
      and financial_spaces.kind = 'personal'
      and financial_spaces.created_by = (select auth.uid())
      and memberships.profile_id = (select auth.uid())
      and memberships.role = 'owner';

    if v_source_space_id is null then
      raise exception using errcode = '42501', message = 'Source account ownership is required';
    end if;
  end if;

  if p_destination_account_id is not null then
    select accounts.space_id, accounts.account_type, accounts.currency
      into v_destination_space_id, v_destination_account_type, v_destination_currency
    from public.accounts
    join public.financial_spaces
      on financial_spaces.id = accounts.space_id
    join public.memberships
      on memberships.space_id = financial_spaces.id
    where accounts.id = p_destination_account_id
      and financial_spaces.id = v_personal_space_id
      and financial_spaces.kind = 'personal'
      and financial_spaces.created_by = (select auth.uid())
      and memberships.profile_id = (select auth.uid())
      and memberships.role = 'owner';

    if v_destination_space_id is null then
      raise exception using errcode = '42501', message = 'Destination account ownership is required';
    end if;
  end if;

  if (p_operation_type = 'income'
      and (p_source_account_id is not null or p_destination_account_id is null or v_destination_account_type = 'credit_card'))
    or (p_operation_type = 'expense'
      and (p_source_account_id is null or p_destination_account_id is not null or v_source_account_type = 'credit_card'))
    or (p_operation_type = 'card_purchase'
      and (p_source_account_id is null or p_destination_account_id is not null or v_source_account_type <> 'credit_card'))
    or (p_operation_type = 'transfer'
      and (p_source_account_id is null or p_destination_account_id is null or p_source_account_id = p_destination_account_id
        or v_source_account_type = 'credit_card' or v_destination_account_type = 'credit_card'
        or v_source_currency <> v_destination_currency))
    or (p_operation_type = 'card_payment'
      and (p_source_account_id is null or p_destination_account_id is null or p_source_account_id = p_destination_account_id
        or v_source_account_type = 'credit_card' or v_destination_account_type <> 'credit_card'
        or v_source_currency <> v_destination_currency)) then
    raise exception using errcode = '22023', message = 'Invalid account combination';
  end if;

  p_items := coalesce(p_items, '[]'::jsonb);

  if jsonb_typeof(p_items) <> 'array' then
    raise exception using errcode = '22023', message = 'Purchase items must be an array';
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object'
      or jsonb_typeof(v_item -> 'description') <> 'string'
      or length(trim(v_item ->> 'description')) = 0
      or jsonb_typeof(v_item -> 'quantity') <> 'number'
      or jsonb_typeof(v_item -> 'unit_price') <> 'number' then
      raise exception using errcode = '22023', message = 'Invalid purchase item';
    end if;

    v_quantity := (v_item ->> 'quantity')::numeric;
    v_unit_price := (v_item ->> 'unit_price')::numeric;

    if v_quantity <= 0 or v_unit_price < 0 then
      raise exception using errcode = '22023', message = 'Invalid purchase item';
    end if;
  end loop;

  if p_client_operation_id is not null then
    select id
      into v_transaction_id
    from public.personal_transactions
    where created_by = (select auth.uid())
      and client_operation_id = p_client_operation_id;

    if v_transaction_id is not null then
      return v_transaction_id;
    end if;
  end if;

  insert into public.personal_transactions (
    personal_space_id,
    operation_type,
    source_account_id,
    destination_account_id,
    amount,
    occurred_on,
    category,
    note,
    merchant,
    created_by,
    client_operation_id
  )
  values (
    v_personal_space_id,
    p_operation_type,
    p_source_account_id,
    p_destination_account_id,
    p_amount,
    p_occurred_on,
    p_category,
    p_note,
    p_merchant,
    (select auth.uid()),
    p_client_operation_id
  )
  on conflict (created_by, client_operation_id) where client_operation_id is not null do nothing
  returning id into v_transaction_id;

  if v_transaction_id is null then
    select id
      into v_transaction_id
    from public.personal_transactions
    where created_by = (select auth.uid())
      and client_operation_id = p_client_operation_id;

    return v_transaction_id;
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_description := trim(v_item ->> 'description');
    v_quantity := (v_item ->> 'quantity')::numeric;
    v_unit_price := (v_item ->> 'unit_price')::numeric;

    insert into public.purchase_items (transaction_id, description, quantity, unit_price)
    values (v_transaction_id, v_description, v_quantity, v_unit_price);
  end loop;

  -- Lock all candidates in stable order. More than one match is ambiguous,
  -- matching findMatchingBenefit's contract. This signature has no channel input,
  -- so it uses the pure matcher's optional-channel behavior (no channel filter).
  if p_operation_type = 'card_purchase' then
    for v_candidate in
      select b.* from public.personal_benefits b
      where b.personal_space_id = v_personal_space_id and b.account_id = p_source_account_id
        and b.status = 'active' and b.currency = v_source_currency
        and p_occurred_on between b.valid_from and b.valid_until
        and extract(dow from p_occurred_on)::smallint = any(b.weekdays)
        and (public.normalize_benefit_merchant(b.merchant_name) = public.normalize_benefit_merchant(p_merchant)
          or exists (select 1 from unnest(b.merchant_aliases) alias
            where public.normalize_benefit_merchant(alias) = public.normalize_benefit_merchant(p_merchant)))
      order by b.id for update of b
    loop
      v_benefit := v_candidate;
      v_match_count := v_match_count + 1;
    end loop;

    if v_match_count = 1 then
      -- A separate statement after the lock observes committed concurrent usage.
      select purchase, rebate into v_used_purchase, v_used_rebate
      from public.personal_benefit_usage(v_benefit, p_occurred_on);
      v_purchase_remaining := greatest(0, v_benefit.purchase_cap - v_used_purchase);
      v_rebate_remaining := greatest(0, v_benefit.rebate_cap - v_used_rebate);
      -- Use the stored, quantized transaction amount and exact integer minor units.
      select least(amount, v_purchase_remaining) into v_eligible_purchase
      from public.personal_transactions where id = v_transaction_id;
      if v_rebate_remaining <= 0 then
        v_eligible_purchase := 0;
      else
        v_eligible_purchase := least(v_eligible_purchase,
          floor(((v_rebate_remaining * 100 * 2 + 1) * 10000 - 1) / (v_benefit.rate_bps * 2)) / 100);
      end if;
      v_estimated_rebate := round(v_eligible_purchase * v_benefit.rate_bps / 10000, 2);
      insert into public.personal_benefit_applications(personal_space_id, transaction_id, benefit_id, original_benefit_id,
        eligible_purchase_amount, estimated_rebate, purchase_remaining, rebate_remaining)
      values (v_personal_space_id, v_transaction_id, v_benefit.id, v_benefit.id, v_eligible_purchase, v_estimated_rebate,
        v_purchase_remaining - v_eligible_purchase, v_rebate_remaining - v_estimated_rebate);
    end if;
  end if;

  return v_transaction_id;
end;
$$;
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

notify pgrst, 'reload schema';

commit;
