begin;

-- A standalone account deletion must preserve benefits. A whole-space deletion
-- can still cascade through both accounts and benefits in the same statement.
alter table public.personal_benefits
  drop constraint personal_benefits_account_id_fkey,
  add constraint personal_benefits_account_id_fkey
    foreign key (account_id) references public.accounts(id) on delete no action;

drop index public.accounts_unique_identity_idx;
create unique index accounts_unique_identity_idx
  on public.accounts (space_id, account_type, currency, lower(trim(institution)),
    lower(trim(name)), coalesce(lower(trim(account_number)), ''));

-- numeric(14,2) already rejects infinities, but admits NaN.
alter table public.accounts
  add constraint accounts_credit_limit_finite_check check (credit_limit <> 'NaN'::numeric),
  add constraint accounts_initial_balance_finite_check check (initial_balance <> 'NaN'::numeric),
  add constraint accounts_opening_debt_finite_check check (opening_debt <> 'NaN'::numeric),
  add constraint accounts_card_number_check check (
    account_type <> 'credit_card' or account_number is null or account_number ~ '^[0-9]{1,4}$'
  );

revoke execute on function public.get_personal_ledger(integer) from public, anon;
grant execute on function public.get_personal_ledger(integer) to authenticated;

-- The surviving group RPC defaults member_ids, so the one-argument client
-- payload continues to work and the surviving function keeps its grants.
drop function public.create_shared_group(text);

-- Keep the existing parameter names and defaults for older clients, but only
-- expose one signature per RPC to avoid ambiguous PostgREST resolution.
drop function public.create_personal_benefit(
  uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text
);
drop function public.update_personal_benefit(
  uuid, uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text
);

create function public.create_personal_benefit(
  p_account_id uuid, p_merchant_name text, p_aliases text[], p_weekdays smallint[],
  p_valid_from date, p_valid_until date, p_rate_bps integer, p_purchase_cap numeric,
  p_currency text, p_channel text, p_conditions text, p_source_url text,
  p_status text default 'draft', p_payment_methods text[] default null
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  v_id := public.save_personal_benefit(null, p_account_id, p_merchant_name, p_aliases, p_weekdays,
    p_valid_from, p_valid_until, p_rate_bps, p_purchase_cap, p_currency, p_channel, p_conditions, p_source_url, p_status);
  -- Reuse the setter's validation. Any failure rolls back the save and its
  -- merchant catalog changes with the same RPC transaction.
  if p_payment_methods is not null then
    perform public.set_personal_benefit_payment_methods(v_id, p_payment_methods);
  end if;
  return v_id;
end;
$$;

create function public.update_personal_benefit(
  p_benefit_id uuid, p_account_id uuid, p_merchant_name text, p_aliases text[], p_weekdays smallint[],
  p_valid_from date, p_valid_until date, p_rate_bps integer, p_purchase_cap numeric,
  p_currency text, p_channel text, p_conditions text, p_source_url text, p_status text,
  p_payment_methods text[] default null
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform public.require_personal_benefit_space(p_account_id);
  if p_benefit_id is null then
    raise exception using errcode = '42501', message = 'Benefit ownership is required';
  end if;
  perform public.save_personal_benefit(p_benefit_id, p_account_id, p_merchant_name, p_aliases, p_weekdays,
    p_valid_from, p_valid_until, p_rate_bps, p_purchase_cap, p_currency, p_channel, p_conditions, p_source_url, p_status);
  if p_payment_methods is not null then
    perform public.set_personal_benefit_payment_methods(p_benefit_id, p_payment_methods);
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
  v_space_id := public.require_personal_benefit_space();
  select * into v_benefit from public.personal_benefits where id = p_benefit_id and personal_space_id = v_space_id;
  if not found then
    raise exception using errcode = '42501', message = 'Benefit ownership is required';
  end if;
  if v_benefit.recurrence <> 'monthly' then
    raise exception using errcode = '22023', message = 'Only monthly benefits can be duplicated';
  end if;
  v_id := public.create_personal_benefit(v_benefit.account_id, v_benefit.merchant_name, v_benefit.merchant_aliases,
    v_benefit.weekdays, p_valid_from, p_valid_until, v_benefit.rate_bps, v_benefit.purchase_cap,
    v_benefit.currency, v_benefit.channel, v_benefit.conditions, v_benefit.source_url, 'draft', v_benefit.payment_methods);
  update public.personal_benefits set source_checked_at = v_benefit.source_checked_at where id = v_id;
  return v_id;
end;
$$;

revoke all on function public.create_personal_benefit(
  uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[]
) from public, anon, authenticated, service_role;
revoke all on function public.update_personal_benefit(
  uuid, uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[]
) from public, anon, authenticated, service_role;

grant execute on function public.create_personal_benefit(
  uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[]
) to authenticated;
grant execute on function public.update_personal_benefit(
  uuid, uuid, text, text[], smallint[], date, date, integer, numeric, text, text, text, text, text, text[]
) to authenticated;

notify pgrst, 'reload schema';

commit;
