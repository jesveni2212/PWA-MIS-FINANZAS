-- Payment methods under which a benefit applies, and visibility of disabled
-- benefits so they can be duplicated.

alter table public.personal_benefits
  add column if not exists payment_methods text[] not null default '{}'
    check (
      array_position(payment_methods, null) is null
      and payment_methods <@ array['physical_card', 'wallet', 'qr', 'app', 'payment_link']::text[]
    );

create function public.set_personal_benefit_payment_methods(p_benefit_id uuid, p_methods text[])
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_space_id uuid; v_methods text[];
begin
  v_space_id := public.require_personal_benefit_space();
  select coalesce(array_agg(distinct method order by method), '{}') into v_methods
  from unnest(coalesce(p_methods, '{}')) as method;
  if v_methods <@ array['physical_card', 'wallet', 'qr', 'app', 'payment_link']::text[] is not true then
    raise exception using errcode = '22023', message = 'Invalid payment methods';
  end if;
  update public.personal_benefits b
  set payment_methods = v_methods, updated_at = timezone('utc', now())
  where b.id = p_benefit_id and b.personal_space_id = v_space_id
    and exists (select 1 from public.accounts a where a.id = b.account_id and a.space_id = v_space_id);
  if not found then
    raise exception using errcode = '42501', message = 'Benefit ownership is required';
  end if;
end;
$$;

revoke all on function public.set_personal_benefit_payment_methods(uuid, text[]) from public, anon, authenticated;
grant execute on function public.set_personal_benefit_payment_methods(uuid, text[]) to authenticated;

-- Same as the previous definition, except disabled benefits are listed too.
-- to_jsonb(b) already exposes payment_methods.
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
    cross join lateral (
      select coalesce(sum(ap.eligible_purchase_amount), 0) purchase, coalesce(sum(ap.estimated_rebate), 0) rebate
      from public.personal_benefit_applications ap join public.personal_transactions t on t.id = ap.transaction_id
      where ap.benefit_id = b.id and ap.personal_space_id = v_space_id and t.personal_space_id = v_space_id
        and t.occurred_on between b.valid_from and b.valid_until
    ) used
    where b.personal_space_id = v_space_id and b.status in ('active', 'draft', 'expired', 'disabled')
      and b.valid_from <= v_month_end and b.valid_until >= v_month_start
  ), '[]'::jsonb));
end;
$$;

revoke all on function public.get_personal_benefits(date) from public, anon, authenticated;
grant execute on function public.get_personal_benefits(date) to authenticated;
