begin;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values
  ('00000000-0000-0000-0000-000000000000', '35000000-0000-4000-8000-000000000001',
    'authenticated', 'authenticated', 'movement-owner@example.invalid', '', now(), '{}', '{}', now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '35000000-0000-4000-8000-000000000002',
    'authenticated', 'authenticated', 'movement-other@example.invalid', '', now(), '{}', '{}', now(), now(), '', '', '', '');

select set_config('request.jwt.claim.sub', '35000000-0000-4000-8000-000000000001', true);
set local role authenticated;

do $$
declare
  v_cash uuid := '35000000-0000-4000-8000-000000001001';
  v_card uuid := '35000000-0000-4000-8000-000000001002';
  v_operation uuid := '35000000-0000-4000-8000-000000002001';
  v_request uuid := '35000000-0000-4000-8000-000000003001';
  v_space uuid;
  v_expense uuid;
  v_original uuid;
  v_later uuid;
  v_replacement uuid;
  v_later_application jsonb;
  v_audit public.personal_transaction_audit;
begin
  select id into v_space from public.financial_spaces where kind = 'personal' and created_by = auth.uid();
  insert into public.accounts (id, space_id, name, currency, initial_balance, account_type, institution, opening_debt)
  values (v_cash, v_space, 'Efectivo', 'USD', 100, 'cash', 'Otro', 0),
         (v_card, v_space, 'Tarjeta', 'USD', 0, 'credit_card', 'Otro', 0);

  v_expense := public.record_personal_transaction('expense', v_cash, null, 20.25, '2026-12-03',
    null, 'original', null, '[{"description":"Pan","quantity":1.25,"unit_price":2.19}]', v_operation);
  if (select current_balance from public.personal_account_balances where id = v_cash) is distinct from 79.75::numeric
      or (public.get_personal_ledger() #>> '{transactions,0,client_operation_id}')::uuid is distinct from v_operation then
    raise exception 'Initial balance or ledger operation ID is wrong';
  end if;

  perform set_config('request.jwt.claim.sub', '35000000-0000-4000-8000-000000000002', true);
  begin
    perform public.void_personal_transaction(v_expense);
    raise exception 'A different owner voided the movement';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.edit_personal_transaction(v_expense, v_request, 'expense', v_cash, null, 5,
      '2026-12-03', null, null, null);
    raise exception 'A different owner edited the movement';
  exception when insufficient_privilege then null;
  end;
  if public.get_personal_transaction_operation(v_operation) is not null then
    raise exception 'A different owner accessed the reservation';
  end if;
  perform set_config('request.jwt.claim.sub', '35000000-0000-4000-8000-000000000001', true);

  if public.void_personal_transaction(v_expense) is distinct from v_expense then
    raise exception 'Void should return the original movement ID';
  end if;
  if (select current_balance from public.personal_account_balances where id = v_cash) is distinct from 100::numeric then
    raise exception 'Voiding did not restore the cash balance';
  end if;
  if exists (select 1 from public.purchase_items where transaction_id = v_expense) then
    raise exception 'Voiding kept live purchase items';
  end if;
  begin
    perform public.void_personal_transaction(v_expense);
    raise exception 'Voiding twice should fail';
  exception when sqlstate 'PT409' then null;
  end;

  begin
    delete from public.accounts where id = v_cash;
    raise exception 'Nonzero opening balance was destroyed';
  exception when foreign_key_violation then null;
  end;
  update public.accounts set initial_balance = 0 where id = v_cash;
  delete from public.accounts where id = v_cash;
  if not found then
    raise exception 'The voided movement blocked account deletion';
  end if;
  if public.record_personal_transaction('expense', v_cash, null, 20.25, '2026-12-03',
    null, null, null, '[]', v_operation) is distinct from v_expense
    or public.get_personal_transaction_operation(v_operation) is distinct from v_expense
    or exists (select 1 from public.personal_transactions where client_operation_id = v_operation) then
    raise exception 'An offline retry did not resolve the original reservation after account deletion';
  end if;

  select * into strict v_audit from public.personal_transaction_audit where original_transaction_id = v_expense;
  if v_audit.actor is distinct from auth.uid() or v_audit.voided_at is null or v_audit.currency <> 'USD'
    or (v_audit.movement ->> 'source_account_id')::uuid is distinct from v_cash
    or v_audit.movement ->> 'occurred_on' is distinct from '2026-12-03'
    or (v_audit.items #>> '{0,unit_price}')::numeric is distinct from 2.19::numeric
    or v_audit.replacement_transaction_id is not null then
    raise exception 'The audit did not preserve the original movement and items';
  end if;
  begin
    update public.personal_transaction_audit set currency = 'PYG' where original_transaction_id = v_expense;
    raise exception 'The owner was able to update the audit';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.personal_transaction_audit where original_transaction_id = v_expense;
    raise exception 'The owner was able to delete the audit';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.personal_transaction_audit select v_audit.*;
    raise exception 'The owner was able to insert an audit row';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', '35000000-0000-4000-8000-000000000002', true);
  if exists (select 1 from public.personal_transaction_audit where original_transaction_id = v_expense) then
    raise exception 'A different owner read the audit';
  end if;
  perform set_config('request.jwt.claim.sub', '35000000-0000-4000-8000-000000000001', true);

  perform public.create_personal_benefit(v_card, 'Mercado', '{}', array[0,1,2,3,4,5,6]::smallint[],
    '2026-12-01', '2026-12-31', 2000, 100, 'USD', 'all', null, null, 'active');
  v_original := public.record_personal_transaction('card_purchase', v_card, null, 80, '2026-12-03',
    null, null, 'Mercado', '[{"description":"Original","quantity":1,"unit_price":80}]');
  v_later := public.record_personal_transaction('card_purchase', v_card, null, 40, '2026-12-04',
    null, null, 'Mercado');
  select to_jsonb(a) into strict v_later_application from public.personal_benefit_applications a
  where transaction_id = v_later;
  if (v_later_application ->> 'eligible_purchase_amount')::numeric is distinct from 20::numeric then
    raise exception 'The later purchase did not respect the original cap';
  end if;

  begin
    perform public.edit_personal_transaction(v_original, v_request, 'card_purchase', v_card, null, -1,
      '2026-12-03', null, null, 'Mercado');
    raise exception 'An invalid replacement passed the record validations';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.edit_personal_transaction(v_original, v_request, 'card_purchase', v_card, null, 'NaN'::numeric,
      '2026-12-03', null, null, 'Mercado');
    raise exception 'The replacement accepted NaN as an amount';
  exception when invalid_parameter_value then null;
  end;
  if not exists (select 1 from public.personal_benefit_applications where transaction_id = v_original)
    or exists (select 1 from public.personal_transaction_audit where original_transaction_id = v_original) then
    raise exception 'An invalid replacement changed the original or its audit';
  end if;

  v_replacement := public.edit_personal_transaction(v_original, v_request, 'card_purchase', v_card, null, 99.50,
    '2026-12-03', null, 'cambio', 'Mercado');
  if public.edit_personal_transaction(v_original, v_request, 'card_purchase', v_card, null, 99.50,
    '2026-12-03', null, 'cambio', 'Mercado') is distinct from v_replacement then
    raise exception 'An edit retry did not return the prior replacement';
  end if;
  begin
    perform public.edit_personal_transaction(v_original, gen_random_uuid(), 'card_purchase', v_card, null, 1,
      '2026-12-03', null, null, 'Mercado');
    raise exception 'A second request edited an already voided movement';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.edit_personal_transaction(v_later, v_request, 'card_purchase', v_card, null, 1,
      '2026-12-04', null, null, 'Mercado');
    raise exception 'An edit UUID was accepted for a different movement';
  exception when sqlstate 'PT409' then null;
  end;
  if (select current_balance from public.personal_account_balances where id = v_card) is distinct from 139.50::numeric then
    raise exception 'The card balance did not reflect the replacement exactly once';
  end if;
  if not exists (
    select 1 from public.personal_benefit_applications
    where transaction_id = v_replacement and eligible_purchase_amount = 80 and estimated_rebate = 16
      and purchase_remaining = 0 and rebate_remaining = 0
  ) or (select to_jsonb(a) from public.personal_benefit_applications a where transaction_id = v_later)
      is distinct from v_later_application then
    raise exception 'The replacement did not reclaim the original cap or it recalculated a later application';
  end if;
  select * into strict v_audit from public.personal_transaction_audit where original_transaction_id = v_original;
  if v_audit.replacement_transaction_id is distinct from v_replacement
      or (v_audit.benefit_applications #>> '{0,estimated_rebate}')::numeric is distinct from 16::numeric
      or exists (select 1 from public.personal_transactions where id = v_original) then
    raise exception 'The edit did not preserve the replacement link and the original benefit application';
  end if;

  perform public.void_personal_transaction(v_replacement);
  perform public.void_personal_transaction(v_later);
  if (select current_balance from public.personal_account_balances where id = v_card) is distinct from 0::numeric
    or exists (select 1 from public.personal_benefit_applications) then
    raise exception 'Voiding the purchases did not restore the debt and benefit availability';
  end if;
  begin
    delete from public.accounts where id = v_card;
    raise exception 'A card with benefits was deleted';
  exception when foreign_key_violation then null;
  end;
  if public.delete_personal_credit_card(v_card, 1) is not null then
    raise exception 'Expected count did not confirm deletion';
  end if;
  if exists (select 1 from public.accounts where id = v_card)
      or exists (select 1 from public.personal_benefits where account_id = v_card) then
    raise exception 'Confirmed deletion did not remove the card and its benefit after voiding';
  end if;
end;
$$;

reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);

do $$
begin
  begin
    perform public.void_personal_transaction(gen_random_uuid());
    raise exception 'Anon invoked void';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.edit_personal_transaction(gen_random_uuid(), gen_random_uuid(), 'income', null, null,
      10, '2026-12-03', null, null, null);
    raise exception 'Anon invoked edit';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.get_personal_transaction_operation(gen_random_uuid());
    raise exception 'Anon invoked lookup';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.personal_transaction_audit;
    raise exception 'Anon read the audit';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
select '1..1';
select 'ok 1 - movement edit, void, reservations, balances, audit and benefit caps';
rollback;
