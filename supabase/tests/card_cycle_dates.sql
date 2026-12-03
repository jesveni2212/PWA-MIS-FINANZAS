begin;

-- The RPC must use Paraguay even when the database session uses another zone.
set local time zone 'Pacific/Kiritimati';

insert into auth.users (id, email, raw_user_meta_data) values
  ('38000000-0000-4000-8000-000000000001', 'card-cycle-owner@example.invalid', '{}'),
  ('38000000-0000-4000-8000-000000000002', 'card-cycle-other@example.invalid', '{}');

select set_config('test.owner_space', id::text, true)
from public.financial_spaces where kind = 'personal' and created_by = '38000000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claim.sub', '38000000-0000-4000-8000-000000000001', true);

do $$
declare
  v_space uuid := current_setting('test.owner_space')::uuid;
  v_card uuid := '38100000-0000-4000-8000-000000000001';
  v_legacy uuid := '38100000-0000-4000-8000-000000000002';
  v_bank uuid := '38100000-0000-4000-8000-000000000003';
  v_operation uuid := '38200000-0000-4000-8000-000000000001';
  v_today date := (statement_timestamp() at time zone 'America/Asuncion')::date;
  v_closing date := v_today - 2;
  v_purchase uuid;
  v_payment uuid;
  v_account jsonb;
begin
  insert into public.accounts (id, space_id, name, currency, account_type, institution,
    opening_debt, statement_closing_date, payment_due_date)
  values (v_card, v_space, 'Dated card', 'USD', 'credit_card', 'Test', 10.13, '2026-12-17', '2027-01-05');

  insert into public.accounts (id, space_id, name, currency, account_type, institution,
    statement_closing_day, payment_due_day)
  values (v_legacy, v_space, 'Legacy card', 'USD', 'credit_card', 'Test', 20, 9),
         (v_bank, v_space, 'Payment bank', 'USD', 'bank', 'Test', null, null);

  if not exists (
    select 1 from public.personal_account_balances
    where id = v_card and statement_closing_day = 17 and payment_due_day = 5
      and statement_closing_date = date '2026-12-17' and payment_due_date = date '2027-01-05'
  ) then raise exception 'Insert should derive the legacy days and expose the two dates'; end if;

  select item into strict v_account from jsonb_array_elements(public.get_personal_ledger(10)->'accounts') item
  where item->>'id' = v_legacy::text;
  if v_account->>'statement_closing_day' is distinct from '20' or v_account->>'payment_due_day' is distinct from '9'
    or v_account->>'statement_closing_date' is not null or v_account->>'payment_due_date' is not null then
    raise exception 'Legacy card should retain its day-only schedule';
  end if;

  update public.accounts set statement_closing_date = '2027-01-18', payment_due_date = '2027-02-06' where id = v_card;
  select item into strict v_account from jsonb_array_elements(public.get_personal_ledger(10)->'accounts') item
  where item->>'id' = v_card::text;
  if v_account->>'statement_closing_day' is distinct from '18' or v_account->>'payment_due_day' is distinct from '6'
    or v_account->>'statement_closing_date' is distinct from '2027-01-18'
    or v_account->>'payment_due_date' is distinct from '2027-02-06' then
    raise exception 'Update should derive both days and expose both dates through the ledger';
  end if;

  begin
    update public.accounts set payment_due_date = null where id = v_card;
    raise exception 'The constraint accepted an incomplete date pair';
  exception when check_violation then null;
  end;
  begin
    update public.accounts set payment_due_date = statement_closing_date where id = v_card;
    raise exception 'The constraint accepted an equal closing and due date';
  exception when check_violation then null;
  end;

  update public.accounts set payment_due_day = 7 where id = v_card;
  if not exists (select 1 from public.accounts where id = v_card
    and statement_closing_date is null and payment_due_date is null
    and statement_closing_day = 18 and payment_due_day = 7
  ) then raise exception 'A legacy update should clear both dates and keep both days'; end if;

  update public.accounts set statement_closing_date = '2027-01-18', payment_due_date = '2027-02-06' where id = v_card;
  update public.accounts set statement_closing_date = null, payment_due_date = null where id = v_card;
  if not exists (select 1 from public.accounts where id = v_card
    and statement_closing_date is null and payment_due_date is null
    and statement_closing_day is null and payment_due_day is null
  ) then raise exception 'A dated cycle can be explicitly removed'; end if;

  v_purchase := public.record_personal_transaction('card_purchase', v_card, null, 50.22, v_closing,
    null, null, null, '[]', v_operation);
  perform public.record_personal_transaction('card_purchase', v_card, null, 100.01, v_closing + 1, null, null, null, '[]');
  perform public.record_personal_transaction('card_purchase', v_card, null, 19.12, v_today + 1, null, null, null, '[]');
  v_payment := public.record_personal_transaction('card_payment', v_bank, v_card, 5.01, v_today, null, null, null, '[]');
  perform public.record_personal_transaction('card_payment', v_bank, v_card, 250.00, v_today + 1, null, null, null, '[]');
  perform public.record_personal_transaction('card_payment', v_bank, v_legacy, 21.00, v_today, null, null, null, '[]');

  if public.get_card_statement_amount(v_card, v_closing, v_today) is distinct from '55.34' then
    raise exception 'Include today payments and closing-day purchases; exclude later purchases and tomorrow payments';
  end if;
  if public.get_card_statement_amount(v_bank, v_closing, v_today) is not null
    or public.get_card_statement_amount(v_card, v_today + 1, v_today) is not null
    or public.get_card_statement_amount(v_card, v_closing, v_today + 1) is not null then
    raise exception 'Reject a non-card, a future close, and a client date differing from Paraguay today';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(public.get_personal_ledger(10)->'transactions') item
    where item->>'id' = v_purchase::text and item->>'client_operation_id' = v_operation::text
  ) then raise exception 'The ledger still exposes client_operation_id'; end if;

  perform public.edit_personal_transaction(v_purchase, gen_random_uuid(), 'card_purchase',
    v_card, null, 30.11, v_closing, null, null, null, '[]');
  if public.get_card_statement_amount(v_card, v_closing, v_today) is distinct from '35.23' then
    raise exception 'An edit should count its replacement only';
  end if;
  perform public.void_personal_transaction(v_payment);
  if public.get_card_statement_amount(v_card, v_closing, v_today) is distinct from '40.24' then
    raise exception 'A voided payment must not reduce the statement';
  end if;
  perform public.record_personal_transaction('card_payment', v_bank, v_card, 250.00, v_today, null, null, null, '[]');
  if public.get_card_statement_amount(v_card, v_closing, v_today)::numeric is distinct from 0 then
    raise exception 'The statement must be floored at zero';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', '38000000-0000-4000-8000-000000000002', true);
do $$
declare v_today date := (statement_timestamp() at time zone 'America/Asuncion')::date;
begin
  if public.get_card_statement_amount('38100000-0000-4000-8000-000000000001', v_today - 2, v_today) is not null then
    raise exception 'A different user obtained a statement';
  end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
  perform public.get_card_statement_amount(null, null, null);
  raise exception 'Anon invoked the statement RPC';
exception when insufficient_privilege then null;
end;
$$;

reset role;
select '1..1';
select 'ok 1 - card cycle dates, legacy writes, statement calculation and access';
rollback;
