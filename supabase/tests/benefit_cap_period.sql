begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('50505050-5050-4050-8050-505050505050', 'cap-owner@example.invalid', '{}'),
  ('60606060-6060-4060-8060-606060606060', 'cap-other@example.invalid', '{}');
set local role authenticated;
select set_config('request.jwt.claim.sub', '50505050-5050-4050-8050-505050505050', true);

do $$
declare
  space_id uuid;
  card_a uuid := '50000000-0000-4000-8000-000000000001';
  card_b uuid := '50000000-0000-4000-8000-000000000002';
  card_c uuid := '50000000-0000-4000-8000-000000000003';
  bank uuid := '50000000-0000-4000-8000-000000000004';
  monthly uuid;
  lifetime uuid;
  copied uuid;
  feb uuid;
  feb_later uuid;
  march uuid;
  moved uuid;
  full_feb uuid;
  full_march uuid;
  retained uuid;
  payment uuid;
  snapshot jsonb;
  retained_snapshot jsonb;
  listed jsonb;
  deletion_count integer;
begin
  select id into strict space_id from public.financial_spaces where created_by = auth.uid() and kind = 'personal';
  insert into public.accounts (id, space_id, name, currency, account_type) values
    (card_a, space_id, 'Card A', 'USD', 'credit_card'),
    (card_b, space_id, 'Card B', 'USD', 'credit_card'),
    (card_c, space_id, 'Card C', 'USD', 'credit_card'),
    (bank, space_id, 'Bank', 'USD', 'bank');
  monthly := public.create_personal_benefit(card_a, 'Salemma', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'active', '{}', 'monthly');
  -- Published client: named arguments, no cap period or payment methods.
  lifetime := public.create_personal_benefit(p_account_id => card_a, p_merchant_name => 'Whole validity',
    p_aliases => '{}', p_weekdays => array[3]::smallint[], p_valid_from => '2027-02-01',
    p_valid_until => '2027-12-31', p_rate_bps => 3000, p_purchase_cap => 100.10,
    p_currency => 'USD', p_channel => 'all', p_conditions => null, p_source_url => null, p_status => 'active');
  if (select cap_period from public.personal_benefits where id = lifetime) <> 'validity' then
    raise exception 'Legacy creates must retain whole-validity caps';
  end if;
  perform public.update_personal_benefit(monthly, card_a, 'Salemma', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'active');
  if (select cap_period from public.personal_benefits where id = monthly) <> 'monthly' then
    raise exception 'Legacy updates must preserve the stored cap period';
  end if;
  copied := public.duplicate_personal_benefit(monthly, '2028-02-01', '2028-12-31');
  if (select cap_period from public.personal_benefits where id = copied) <> 'monthly' then
    raise exception 'Duplicate lost the monthly cap';
  end if;
  copied := public.duplicate_personal_benefit(lifetime, '2028-02-01', '2028-12-31');
  if (select cap_period from public.personal_benefits where id = copied) <> 'validity' then
    raise exception 'Duplicate changed a legacy cap';
  end if;
  begin
    perform public.create_personal_benefit(card_a, 'Invalid period', '{}', array[3]::smallint[],
      '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'draft', '{}', 'weekly');
    raise exception 'Invalid cap period accepted';
  exception when check_violation then null;
  end;
  if exists (select 1 from public.personal_benefits where merchant_name = 'Invalid period') then
    raise exception 'Failed creation was not atomic';
  end if;

  feb := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-02-03', null, null, 'Salemma');
  march := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-03-03', null, null, 'Salemma');
  if (select count(*) from public.personal_benefit_applications where transaction_id in (feb, march)
      and eligible_purchase_amount = 100.10 and estimated_rebate = 30.03 and rebate_remaining = 0) <> 2 then
    raise exception 'February and March must each get their own exact monthly cap';
  end if;
  full_feb := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-02-03', null, null, 'Whole validity');
  full_march := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-03-03', null, null, 'Whole validity');
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = full_feb) <> 30.03
    or (select estimated_rebate from public.personal_benefit_applications where transaction_id = full_march) <> 0 then
    raise exception 'The whole-validity cap must stay exhausted in March';
  end if;
  select item into strict listed from jsonb_array_elements(public.get_personal_benefits('2027-03-17')->'benefits') item
  where item->>'id' = monthly::text;
  if (listed->>'used_purchase')::numeric <> 100.10 or (listed->>'used_rebate')::numeric <> 30.03
    or (listed->>'remaining_purchase')::numeric <> 0 then
    raise exception 'Listing and purchase disagree about March';
  end if;

  feb_later := public.record_personal_transaction('card_purchase', card_a, null, 80, '2027-02-10', null, null, 'Salemma');
  select to_jsonb(a) into strict snapshot from public.personal_benefit_applications a where transaction_id = feb_later;
  moved := public.edit_personal_transaction(feb, gen_random_uuid(), 'card_purchase', card_a, null,
    200, '2027-03-10', null, null, 'Salemma');
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = moved) <> 0
    or (select to_jsonb(a) from public.personal_benefit_applications a where transaction_id = feb_later) is distinct from snapshot then
    raise exception 'Moving into an exhausted month must not reassign other applications';
  end if;
  select item into strict listed from jsonb_array_elements(public.get_personal_benefits('2027-02-01')->'benefits') item
  where item->>'id' = monthly::text;
  if (listed->>'used_purchase')::numeric <> 0 or (listed->>'remaining_purchase')::numeric <> 100.10 then
    raise exception 'Editing across months did not release February';
  end if;
  retained := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-02-17', null, null, 'Salemma');
  perform public.void_personal_transaction(march);
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = moved) <> 0 then
    raise exception 'Voiding must preserve the later purchase allocation';
  end if;
  march := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-03-17', null, null, 'Salemma');
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = march) <> 30.03 then
    raise exception 'Voiding did not release March availability';
  end if;
  full_feb := public.edit_personal_transaction(full_feb, gen_random_uuid(), 'card_purchase', card_a, null,
    200, '2027-03-10', null, null, 'Whole validity');
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = full_feb) <> 30.03 then
    raise exception 'Whole-validity edit failed to reclaim its original allocation';
  end if;
  perform public.void_personal_transaction(full_feb);
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = full_march) <> 0 then
    raise exception 'Whole-validity void changed another allocation';
  end if;
  full_march := public.record_personal_transaction('card_purchase', card_a, null, 200, '2027-03-17', null, null, 'Whole validity');
  if (select estimated_rebate from public.personal_benefit_applications where transaction_id = full_march) <> 30.03 then
    raise exception 'Whole-validity void failed to release availability';
  end if;

  -- Move the promotion after it has applications on card A. B itself has none.
  select to_jsonb(a) into strict retained_snapshot from public.personal_benefit_applications a where transaction_id = retained;
  perform public.update_personal_benefit(monthly, card_b, 'Salemma', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'active', '{}', 'monthly');
  perform public.create_personal_benefit(card_b, 'Draft', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'draft');
  perform public.create_personal_benefit(card_b, 'Expired', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'expired');
  perform public.create_personal_benefit(card_b, 'Disabled', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'disabled');
  begin
    delete from public.accounts where id = card_b;
    raise exception 'Published direct DELETE bypassed confirmation';
  exception when foreign_key_violation then null;
  end;
  if public.delete_personal_credit_card(card_b) <> 4 or public.delete_personal_credit_card(card_b, 3) <> 4 then
    raise exception 'Preview and stale confirmation must count every status';
  end if;
  perform public.create_personal_benefit(card_b, 'Concurrent draft', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'draft');
  if public.delete_personal_credit_card(card_b, 4) <> 5 then
    raise exception 'Changed count must request a new confirmation';
  end if;
  deletion_count := public.delete_personal_credit_card(card_b, 5);
  if deletion_count is not null or exists (select 1 from public.accounts where id = card_b)
    or exists (select 1 from public.personal_benefits where account_id = card_b) then
    raise exception 'Confirmed card deletion failed';
  end if;
  if not exists (select 1 from public.personal_benefit_applications a where transaction_id = retained
    and benefit_id is null and original_benefit_id = monthly
    and to_jsonb(a) - 'benefit_id' = retained_snapshot - 'benefit_id') then
    raise exception 'Deleting B lost or hid the application on A';
  end if;
  select item->'benefit_application' into strict listed
  from jsonb_array_elements(public.get_personal_ledger()->'transactions') item where item->>'id' = retained::text;
  if listed->>'original_benefit_id' is distinct from monthly::text
    or (listed->>'estimated_rebate')::numeric is distinct from 30.03::numeric then
    raise exception 'Ledger lost the orphaned application';
  end if;
  begin
    perform public.delete_personal_credit_card(card_a, 2);
    raise exception 'Card with source movements was deleted';
  exception when foreign_key_violation then null;
  end;
  payment := public.record_personal_transaction('card_payment', bank, card_c, 1, '2027-03-03', null, null, null);
  begin
    perform public.delete_personal_credit_card(card_c, 0);
    raise exception 'Card with destination movements was deleted';
  exception when foreign_key_violation then null;
  end;
  perform public.void_personal_transaction(payment);
  deletion_count := public.delete_personal_credit_card(card_c, 0);
  if deletion_count is not null then raise exception 'Empty card deletion failed'; end if;

  perform set_config('test.retained_transaction', retained::text, true);
  perform set_config('request.jwt.claim.sub', '60606060-6060-4060-8060-606060606060', true);
  if exists (select 1 from public.personal_benefit_applications where transaction_id = retained) then
    raise exception 'Another owner can read an orphaned application';
  end if;
  begin
    perform public.delete_personal_credit_card(card_a, 0);
    raise exception 'Another owner deleted a card';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
delete from public.memberships where profile_id = '50505050-5050-4050-8050-505050505050';
set local role authenticated;
select set_config('request.jwt.claim.sub', '50505050-5050-4050-8050-505050505050', true);
do $$begin
  if exists (select 1 from public.personal_benefit_applications where transaction_id = current_setting('test.retained_transaction')::uuid) then
    raise exception 'Application RLS must also require space membership';
  end if;
end$$;
reset role;
do $$begin
  if has_function_privilege('anon', 'public.delete_personal_credit_card(uuid,integer)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.personal_benefit_usage(public.personal_benefits,date)', 'EXECUTE') then
    raise exception 'New RPC/helper grants are too broad';
  end if;
  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_personal_benefit') <> 1
    or (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'update_personal_benefit') <> 1 then
    raise exception 'PostgREST RPC overloads are ambiguous';
  end if;
end$$;
rollback;
