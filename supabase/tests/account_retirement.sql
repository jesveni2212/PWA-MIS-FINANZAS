begin;
select no_plan();
insert into auth.users(id,email,raw_user_meta_data) values
 ('77000000-0000-4000-8000-000000000001','retirement-owner@example.invalid','{}'),
 ('77000000-0000-4000-8000-000000000002','retirement-other@example.invalid','{}');
select set_config('request.jwt.claim.sub','77000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$
declare
 s uuid; b uuid := '77000000-0000-4000-8000-000000001001';
 r uuid := '77000000-0000-4000-8000-000000001002';
 c uuid := '77000000-0000-4000-8000-000000001003';
 empty_account uuid := '77000000-0000-4000-8000-000000001004';
 purchase uuid; replacement uuid; payment uuid; benefit uuid;
 op uuid := '77000000-0000-4000-8000-000000002001';
 req uuid := '77000000-0000-4000-8000-000000003001';
begin
 select id into strict s from public.financial_spaces where created_by=auth.uid() and kind='personal';
 insert into public.accounts(id,space_id,name,currency,account_type,initial_balance) values
 (b,s,'Survivor','USD','bank',100.25),(r,s,'Retiring bank','USD','bank',0),
 (c,s,'Retiring card','USD','credit_card',0),(empty_account,s,'Empty','USD','cash',0.01);
 begin
   delete from public.accounts where id=empty_account;
   raise exception 'Direct DELETE destroyed nonzero cash';
 exception when foreign_key_violation then null; end;
 begin
   perform public.retire_personal_account(empty_account,0);
   raise exception 'RPC destroyed nonzero cash';
 exception when check_violation then null; end;
 update public.accounts set initial_balance=0 where id=empty_account;
 perform public.retire_personal_account(empty_account,0);
 if exists(select 1 from public.accounts where id=empty_account) then
   raise exception 'Empty account was not physically deleted'; end if;
 begin
   insert into public.accounts(space_id,name,currency,retired_at) values(s,'Forged','USD',now());
   raise exception 'Client inserted retired account';
 exception when insufficient_privilege then null; end;
 perform public.record_personal_transaction('transfer',b,r,0.10,'2026-12-01',null,null,null);
 perform public.record_personal_transaction('transfer',r,b,0.10,'2026-12-01',null,null,null);
 update public.accounts set payment_account_id=r where id=c;
 benefit := public.create_personal_benefit(c,'Shop','{}',array[0,1,2,3,4,5,6]::smallint[],
   '2026-01-01','2027-12-31',1000,100,'USD','all',null,null,'active');
 purchase := public.record_personal_transaction('card_purchase',c,null,0.30,'2026-12-01',null,null,'Shop','[]',op);
 replacement := public.edit_personal_transaction(purchase,req,'card_purchase',c,null,0.30,'2026-12-01',null,null,'Shop');
 begin
   perform public.retire_personal_account(c,1);
   raise exception 'Card debt accepted';
 exception when check_violation then null; end;
 payment := public.record_personal_transaction('card_payment',b,c,0.31,'2026-12-01',null,null,null);
 begin
   perform public.retire_personal_account(c,1);
   raise exception 'Card credit accepted';
 exception when check_violation then null; end;
 perform public.void_personal_transaction(payment);
 payment := public.record_personal_transaction('card_payment',b,c,0.30,'2026-12-01',null,null,null);
 -- Published signature remains callable without account_id.
 perform public.create_personal_reminder('Generic reminder',null,null,null,'monthly','{"day":1}','2026-12-01',1::smallint,'America/Asuncion');
 perform public.create_personal_reminder('Linked card reminder',null,null,null,'monthly','{"day":1}','2026-12-01',1::smallint,'America/Asuncion',c);
 if public.retire_personal_account(c,0) <> 1 or (select retired_at from public.accounts where id=c) is not null then
   raise exception 'Count mismatch retired the card'; end if;
 -- Actual e889a73 contract: preview integer, confirm NULL.
 if public.delete_personal_credit_card(c) <> 1 or public.delete_personal_credit_card(c,1) is not null then
   raise exception 'Published card deletion contract changed'; end if;
 if exists(select 1 from public.personal_benefits where id=benefit)
   or exists(select 1 from public.financial_reminders where account_id=c) then
   raise exception 'Dependent benefits/reminders survived'; end if;
 begin
   perform public.record_personal_transaction('card_purchase',c,null,0.01,'2026-12-01',null,null,null);
   raise exception 'Retired card accepted purchase';
 exception when invalid_parameter_value then null; end;
 begin
   perform public.void_personal_transaction(payment);
   raise exception 'Retired account movement voided';
 exception when invalid_parameter_value then null; end;
 begin
   perform public.edit_personal_transaction(payment,gen_random_uuid(),'card_payment',b,c,0.1,'2026-12-01',null,null,null);
   raise exception 'Retired account movement edited';
 exception when invalid_parameter_value then null; end;
 begin
   update public.accounts set name='Changed' where id=c;
   raise exception 'Retired card edited';
 exception when invalid_parameter_value then null; end;
 begin
   perform public.create_personal_reminder('Invalid',null,null,null,'monthly','{"day":1}','2026-12-01',1::smallint,'America/Asuncion',c);
   raise exception 'Retired reminder accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform public.create_personal_benefit(c,'Invalid','{}',array[1]::smallint[],'2026-01-01','2027-12-31',1000,100,'USD','all',null,null,'active');
   raise exception 'Retired benefit accepted';
 exception when invalid_parameter_value then null; end;
 perform public.restore_personal_account(c);
 if exists(select 1 from public.personal_benefits where account_id=c) then raise exception 'Recovery restored benefits'; end if;
 perform public.retire_personal_account(c,0);
 -- Actual published bank DELETE: returns successfully but preserves history.
 delete from public.accounts where id=r;
 if not exists(select 1 from public.accounts where id=r and retired_at is not null)
   or (select payment_account_id from public.accounts where id=c) is not null then
   raise exception 'Published bank DELETE failed to retire safely or clear links'; end if;
 if (select current_balance from public.personal_account_balances where id=b) is distinct from 99.95::numeric then
   raise exception 'Retirement changed survivor balance'; end if;
 perform set_config('test.retirement.payment',payment::text,true);
 perform set_config('test.retirement.purchase',purchase::text,true);
 perform set_config('test.retirement.replacement',replacement::text,true);
 perform set_config('request.jwt.claim.sub','77000000-0000-4000-8000-000000000002',true);
 begin
   perform public.restore_personal_account(c);
   raise exception 'Other owner restored account';
 exception when insufficient_privilege then null; end;
end$$;
reset role;
select set_config('request.jwt.claim.sub','',true);
-- Only privileged fixtures advance time; no client-exposed clock parameter.
update public.accounts set retired_at=clock_timestamp()-interval '720 hours' where id='77000000-0000-4000-8000-000000001002';
select is((select count(*) from public.list_personal_account_purge_candidates()),1::bigint,'Dry-run only lists expired accounts');
select is(public.purge_retired_personal_accounts(),1,'Purges expired bank');
select is(public.purge_retired_personal_accounts(),0,'Purge is idempotent');
select is((select current_balance from public.personal_account_balances where id='77000000-0000-4000-8000-000000001001'),99.95::numeric,'Both transfer directions preserve exact survivor balance');
select is((select count(*) from public.personal_transactions where purged_source_label is not null),1::bigint,'Purged source retained');
select is((select count(*) from public.personal_transactions where purged_destination_label is not null),1::bigint,'Purged destination retained');
update public.accounts set retired_at=clock_timestamp()-interval '720 hours' where id='77000000-0000-4000-8000-000000001003';
set local role authenticated;
select set_config('request.jwt.claim.sub','77000000-0000-4000-8000-000000000001',true);
select throws_ok($$select public.restore_personal_account('77000000-0000-4000-8000-000000001003')$$,'22023','Account recovery period expired','Expiry enforced before cron');
select throws_ok(format('select public.void_personal_transaction(%L)',(select id from public.personal_transactions where purged_source_label is not null)),'22023','Movement has a purged account','Retained movement cannot be voided');
select throws_ok($$select public.purge_retired_personal_accounts()$$,'42501',null,'Client cannot run purge');
select throws_ok($$select * from public.list_personal_account_purge_candidates()$$,'42501',null,'Client cannot inspect purge candidates');
reset role;
select set_config('request.jwt.claim.sub','',true);
select is(public.purge_retired_personal_accounts(),1,'Purges card');
select is((select current_balance from public.personal_account_balances where id='77000000-0000-4000-8000-000000001001'),99.95::numeric,'Payment survives card purge with exact bank balance');
select is((select count(*) from public.personal_transaction_audit where personal_space_id=(select space_id from public.accounts where id='77000000-0000-4000-8000-000000001001')),0::bigint,'Card audit snapshots purged');
set local role authenticated;
select set_config('request.jwt.claim.sub','77000000-0000-4000-8000-000000000001',true);
select is(public.record_personal_transaction('card_purchase','77000000-0000-4000-8000-000000001003',null,0.30,'2026-12-01',null,null,'Shop','[]','77000000-0000-4000-8000-000000002001'),current_setting('test.retirement.purchase')::uuid,'Offline insert retry after purge returns receipt');
select is(public.edit_personal_transaction(current_setting('test.retirement.purchase')::uuid,'77000000-0000-4000-8000-000000003001','card_purchase','77000000-0000-4000-8000-000000001003',null,0.30,'2026-12-01',null,null,'Shop'),current_setting('test.retirement.replacement')::uuid,'Edit retry works after audit purge');
select throws_ok(format('select public.edit_personal_transaction(%L,gen_random_uuid(),%L,%L,null,0.1,%L,null,null,null)',current_setting('test.retirement.payment'),'expense','77000000-0000-4000-8000-000000001001','2026-12-01'),'22023','Movement has a purged account','Purged payment cannot be edited');
-- Zero the remaining account through an explicit initial-balance correction.
update public.accounts set initial_balance=0.30 where id='77000000-0000-4000-8000-000000001001';
select is(public.retire_personal_account('77000000-0000-4000-8000-000000001001',0),null::integer,'Second counterpart can retire');
reset role;
select set_config('request.jwt.claim.sub','',true);
update public.accounts set retired_at=clock_timestamp()-interval '721 hours' where id='77000000-0000-4000-8000-000000001001';
select is(public.purge_retired_personal_accounts(),1,'Purges second counterpart');
select is((select count(*) from public.personal_transactions where created_by='77000000-0000-4000-8000-000000000001'),0::bigint,'No survivor deletes one-sided retained movements');
select is((select count(*) from public.financial_reminders where name='Generic reminder'),1::bigint,'Unlinked reminder preserved');
select ok(not has_function_privilege('anon','public.retire_personal_account(uuid,integer)','EXECUTE'),'Anonymous retirement denied');
select ok(not has_function_privilege('authenticated','public.assert_personal_accounts_active(uuid,uuid,uuid)','EXECUTE'),'Private helper denied');
select * from finish();
rollback;
