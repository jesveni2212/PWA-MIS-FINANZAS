begin;

select no_plan();

insert into auth.users (id, email, raw_user_meta_data)
values
  ('30303030-3030-4030-8030-303030303030', 'review-owner@example.com', '{}'),
  ('40404040-4040-4040-8040-404040404040', 'review-other@example.com', '{}');

select set_config('test.owner_space', id::text, true)
from public.financial_spaces where created_by = '30303030-3030-4030-8030-303030303030' and kind = 'personal';

insert into public.accounts (id, space_id, name, currency, account_type, institution, account_number)
select fixture.id::uuid, s.id, fixture.name, fixture.currency, fixture.kind, 'Entidad de prueba', fixture.number
from (values
  ('30000000-0000-4000-8000-000000000001', '30303030-3030-4030-8030-303030303030', 'Owner card', 'PYG', 'credit_card', '0012'),
  ('30000000-0000-4000-8000-000000000002', '30303030-3030-4030-8030-303030303030', 'Owner bank', 'PYG', 'bank', 'ABCD1234'),
  ('30000000-0000-4000-8000-000000000003', '30303030-3030-4030-8030-303030303030', 'USD bank', 'USD', 'bank', null),
  ('30000000-0000-4000-8000-000000000004', '30303030-3030-4030-8030-303030303030', 'Owner cash', 'PYG', 'cash', null),
  ('40000000-0000-4000-8000-000000000001', '40404040-4040-4040-8040-404040404040', 'Other bank', 'PYG', 'bank', null)
) as fixture(id, owner_id, name, currency, kind, number)
join public.financial_spaces s on s.created_by = fixture.owner_id::uuid and s.kind = 'personal';

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', '30303030-3030-4030-8030-303030303030', true);

with edited as (
  update public.accounts set institution = 'New institution'
  where id in ('30000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001')
  returning id
)
select is(array_agg(id), array['30000000-0000-4000-8000-000000000002']::uuid[],
  'account updates are confined to the owner') from edited;
with deleted as (
  delete from public.accounts where id = '40000000-0000-4000-8000-000000000001' returning id
)
select is(count(*), 0::bigint, 'a foreign account cannot be deleted') from deleted;

select throws_ok($$update public.accounts set payment_account_id = '40000000-0000-4000-8000-000000000001'
  where id = '30000000-0000-4000-8000-000000000001'$$, '23514', 'Invalid payment account', 'cannot link a foreign bank');
select throws_ok($$update public.accounts set payment_account_id = '30000000-0000-4000-8000-000000000003'
  where id = '30000000-0000-4000-8000-000000000001'$$, '23514', 'Invalid payment account', 'cannot link a bank in another currency');
select throws_ok($$update public.accounts set payment_account_id = '30000000-0000-4000-8000-000000000004'
  where id = '30000000-0000-4000-8000-000000000001'$$, '23514', 'Invalid payment account', 'cannot link a cash account');
select lives_ok($$update public.accounts set payment_account_id = '30000000-0000-4000-8000-000000000002'
  where id = '30000000-0000-4000-8000-000000000001'$$, 'can link an owned bank in the same currency');
select is((select payment_account_id from public.accounts where id = '30000000-0000-4000-8000-000000000001'),
  '30000000-0000-4000-8000-000000000002'::uuid, 'payment link is saved');
with deleted as (
  delete from public.accounts where id = '30000000-0000-4000-8000-000000000002' returning id
)
select is(count(*), 1::bigint, 'the owner can delete an unused bank account') from deleted;
select is((select payment_account_id from public.accounts where id = '30000000-0000-4000-8000-000000000001'),
  null::uuid, 'deleting a linked bank clears the link');

select lives_ok($$insert into public.accounts (space_id, name, currency, account_type, institution, account_number)
  values (current_setting('test.owner_space')::uuid, 'Owner card', 'USD', 'credit_card', 'Entidad de prueba', '0012')$$,
  'the same account identity can exist in a second currency');
select throws_ok($$insert into public.accounts (space_id, name, currency, account_type, institution, account_number)
  values (current_setting('test.owner_space')::uuid, ' owner CARD ', 'PYG', 'credit_card', ' entidad de prueba ', '0012')$$,
  '23505', null, 'the normalized identity remains unique within a currency');

select throws_ok(format('update public.accounts set %I = %L where id = %L',
  field, 'NaN', '30000000-0000-4000-8000-000000000001'),
  '23514', null, field || ' rejects NaN')
from unnest(array['credit_limit', 'initial_balance', 'opening_debt']) as field;
select throws_ok(format('update public.accounts set account_number = %L where id = %L',
  invalid_number, '30000000-0000-4000-8000-000000000001'),
  '23514', null, 'cards reject invalid identifiers')
from unnest(array['12345', '12AB', ' 123']) as invalid_number;

select lives_ok($$select public.create_personal_benefit(
  p_account_id => '30000000-0000-4000-8000-000000000001', p_merchant_name => 'Legacy call',
  p_aliases => '{}', p_weekdays => array[2]::smallint[], p_valid_from => '2026-12-01', p_valid_until => '2026-12-31',
  p_rate_bps => 2000, p_purchase_cap => 100, p_currency => 'PYG', p_channel => 'all',
  p_conditions => null, p_source_url => null)$$, 'older named create arguments still work');
select is((select status from public.personal_benefits where merchant_name = 'Legacy call'), 'draft',
  'the older named create call still defaults to draft');

select throws_ok($$do $block$
begin
  delete from public.accounts where id = '30000000-0000-4000-8000-000000000001';
  raise exception 'Card deletion was not rejected';
end;
$block$ $$, '23503', null, 'a card with a benefit and no movements cannot be deleted');
select is((select count(*) from public.personal_benefits where merchant_name = 'Legacy call'), 1::bigint,
  'a rejected card deletion preserves its benefit');

savepoint confirmed_card_delete;
select is(public.delete_personal_credit_card('30000000-0000-4000-8000-000000000001'),
  (select count(*)::integer from public.personal_benefits where account_id = '30000000-0000-4000-8000-000000000001'),
  'preview counts every benefit before deleting');
select is(public.delete_personal_credit_card('30000000-0000-4000-8000-000000000001',
  (select count(*)::integer from public.personal_benefits where account_id = '30000000-0000-4000-8000-000000000001')),
  null::integer, 'confirmed deletion removes a card with benefits and no movements');
select is((select count(*) from public.accounts where id = '30000000-0000-4000-8000-000000000001'),
  0::bigint, 'the confirmed card is gone');
rollback to savepoint confirmed_card_delete;

select lives_ok($$select public.create_personal_benefit(
  p_account_id => '30000000-0000-4000-8000-000000000001', p_merchant_name => 'Atomic save',
  p_aliases => '{}', p_weekdays => array[2]::smallint[], p_valid_from => '2026-12-01', p_valid_until => '2026-12-31',
  p_rate_bps => 2000, p_purchase_cap => 100, p_currency => 'PYG', p_channel => 'all',
  p_conditions => null, p_source_url => null, p_status => 'active',
  p_payment_methods => array['qr', 'app', 'qr'])$$, 'creates a benefit and methods in one call');
select is((select payment_methods from public.personal_benefits where merchant_name = 'Atomic save'),
  array['app', 'qr'], 'create applies the legacy setter normalization');
select set_config('test.atomic_benefit', id::text, true)
from public.personal_benefits where merchant_name = 'Atomic save';

select throws_ok($$select public.create_personal_benefit(
  p_account_id => '30000000-0000-4000-8000-000000000001', p_merchant_name => 'Invalid create',
  p_aliases => array['Uncommitted alias'], p_weekdays => array[2]::smallint[], p_valid_from => '2026-12-01', p_valid_until => '2026-12-31',
  p_rate_bps => 2000, p_purchase_cap => 100, p_currency => 'PYG', p_channel => 'all',
  p_conditions => null, p_source_url => null, p_payment_methods => array['cash'])$$,
  '22023', 'Invalid payment methods', 'invalid methods abort creation');
select throws_ok($$select public.update_personal_benefit(
  p_benefit_id => (select id from public.personal_benefits where merchant_name = 'Atomic save'),
  p_account_id => '30000000-0000-4000-8000-000000000001', p_merchant_name => 'Invalid update',
  p_aliases => '{}', p_weekdays => array[2]::smallint[], p_valid_from => '2026-12-01', p_valid_until => '2026-12-31',
  p_rate_bps => 2000, p_purchase_cap => 200, p_currency => 'PYG', p_channel => 'all',
  p_conditions => 'Uncommitted', p_source_url => null, p_status => 'disabled',
  p_payment_methods => array['qr', null])$$, '22023', 'Invalid payment methods', 'a null method aborts editing');
select is((select jsonb_build_object('merchant_name', merchant_name, 'status', status,
    'purchase_cap', purchase_cap, 'conditions', conditions, 'payment_methods', payment_methods)
  from public.personal_benefits where merchant_name = 'Atomic save'),
  '{"merchant_name":"Atomic save","status":"active","purchase_cap":100,"conditions":null,"payment_methods":["app","qr"]}'::jsonb,
  'rejected editing preserves the original benefit and its methods');

select is((select count(*) from public.personal_benefits where merchant_name in ('Invalid create', 'Invalid update')),
  0::bigint, 'neither rejected save leaves a benefit');
reset role;
select is((select count(*) from public.benefit_merchants where canonical_name in ('Invalid create', 'Invalid update')),
  0::bigint, 'the rejected saves roll back catalog changes');
select is((select count(*) from public.benefit_merchant_aliases where normalized_alias = 'uncommitted alias'),
  0::bigint, 'the rejected creation rolls back new aliases');

set local role authenticated;
select lives_ok($$select public.update_personal_benefit(
  p_benefit_id => (select id from public.personal_benefits where merchant_name = 'Atomic save'),
  p_account_id => '30000000-0000-4000-8000-000000000001', p_merchant_name => 'Atomic save',
  p_aliases => '{}', p_weekdays => array[2]::smallint[], p_valid_from => '2026-12-01', p_valid_until => '2026-12-31',
  p_rate_bps => 2000, p_purchase_cap => 120, p_currency => 'PYG', p_channel => 'all',
  p_conditions => null, p_source_url => null, p_status => 'active')$$,
  'older named update arguments still work');
select is((select payment_methods from public.personal_benefits where merchant_name = 'Atomic save'),
  array['app', 'qr'], 'an omitted update argument preserves methods');

select lives_ok($$select public.set_personal_benefit_payment_methods(
  (select id from public.personal_benefits where merchant_name = 'Atomic save'), array['wallet', 'qr', 'wallet'])$$,
  'the owner can still use the setter');
select is((select payment_methods from public.personal_benefits where merchant_name = 'Atomic save'),
  array['qr', 'wallet'], 'the setter persists normalized methods');

select lives_ok($$select public.duplicate_personal_benefit(
  (select id from public.personal_benefits where merchant_name = 'Atomic save'),
  '2027-01-01', '2027-01-31')$$, 'owner can duplicate a benefit with methods');
select is((select payment_methods from public.personal_benefits where merchant_name = 'Atomic save' and valid_from = '2027-01-01'),
  array['qr', 'wallet'], 'duplication copies payment methods');

select lives_ok($$select public.update_personal_benefit(
  (select id from public.personal_benefits where merchant_name = 'Atomic save' and valid_from = '2026-12-01'),
  '30000000-0000-4000-8000-000000000001', 'Atomic save', '{}', array[2]::smallint[],
  '2026-12-01', '2026-12-31', 2000, 120, 'PYG', 'all', null, null, 'active', '{}'::text[])$$, 'update accepts an empty array');
select is((select payment_methods from public.personal_benefits where merchant_name = 'Atomic save' and valid_from = '2026-12-01'),
  '{}'::text[], 'an explicitly empty array clears methods');

select set_config('request.jwt.claim.sub', '40404040-4040-4040-8040-404040404040', true);
select throws_ok($$select public.set_personal_benefit_payment_methods(
  nullif(current_setting('test.atomic_benefit', true), '')::uuid, array['qr'])$$,
  '42501', 'Benefit ownership is required', 'the setter rejects a foreign owner');
select throws_ok($$select public.update_personal_benefit(
  nullif(current_setting('test.atomic_benefit', true), '')::uuid,
  '30000000-0000-4000-8000-000000000001', 'Foreign update', '{}', array[2]::smallint[],
  '2026-12-01', '2026-12-31', 2000, 100, 'PYG', 'all', null, null, 'disabled', array['qr'])$$,
  '42501', null, 'the new update signature rejects a foreign owner');
select throws_ok($$select public.create_personal_benefit(
  '30000000-0000-4000-8000-000000000001', 'Foreign create', '{}', array[2]::smallint[],
  '2026-12-01', '2026-12-31', 2000, 100, 'PYG', 'all', null, null, 'active', array['qr'])$$,
  '42501', 'Account ownership is required', 'the new create signature rejects a foreign account');

reset role;
select ok(to_regprocedure('public.create_personal_benefit(uuid,text,text[],smallint[],date,date,integer,numeric,text,text,text,text,text)') is null,
  'obsolete create signature is removed');
select ok(to_regprocedure('public.update_personal_benefit(uuid,uuid,text,text[],smallint[],date,date,integer,numeric,text,text,text,text,text)') is null,
  'obsolete update signature is removed');

select ok(has_function_privilege('authenticated', signature, 'EXECUTE'),
    coalesce(signature::text, 'missing RPC') || ' is executable by authenticated'),
  ok(not has_function_privilege('anon', signature, 'EXECUTE'),
    coalesce(signature::text, 'missing RPC') || ' is inaccessible to anon'),
  ok(not has_function_privilege('public', signature, 'EXECUTE'),
    coalesce(signature::text, 'missing RPC') || ' has no public execute grant')
from (values
  ('set_personal_benefit_payment_methods(uuid,text[])'::regprocedure),
  ('get_personal_ledger(integer)'::regprocedure),
  ('duplicate_personal_benefit(uuid,date,date)'::regprocedure),
  (to_regprocedure('public.create_personal_benefit(uuid,text,text[],smallint[],date,date,integer,numeric,text,text,text,text,text,text[],text)')),
  (to_regprocedure('public.update_personal_benefit(uuid,uuid,text,text[],smallint[],date,date,integer,numeric,text,text,text,text,text,text[],text)'))
) as rpc(signature);

select ok(not has_function_privilege('service_role', signature, 'EXECUTE'),
  coalesce(signature::text, 'missing benefit RPC') || ' grants execute only to authenticated')
from (values
  (to_regprocedure('public.create_personal_benefit(uuid,text,text[],smallint[],date,date,integer,numeric,text,text,text,text,text,text[],text)')),
  (to_regprocedure('public.update_personal_benefit(uuid,uuid,text,text[],smallint[],date,date,integer,numeric,text,text,text,text,text,text[],text)'))
) as rpc(signature);

set local role anon;
select set_config('request.jwt.claim.role', 'anon', true);
select set_config('request.jwt.claim.sub', '', true);
select throws_ok($$select public.get_personal_ledger(50)$$,
  '42501', 'permission denied for function get_personal_ledger', 'anonymous users cannot execute the ledger');
select throws_ok($$select public.set_personal_benefit_payment_methods(null, '{}'::text[])$$,
  '42501', 'permission denied for function set_personal_benefit_payment_methods', 'anonymous users cannot execute the setter');
reset role;

select lives_ok($$delete from public.financial_spaces where id = current_setting('test.owner_space')::uuid$$,
  'deleting the entire space cascades through cards and benefits');
select is((select count(*) from public.personal_benefits where personal_space_id = current_setting('test.owner_space')::uuid),
  0::bigint, 'space deletion removes its benefits');

select * from finish();
rollback;
