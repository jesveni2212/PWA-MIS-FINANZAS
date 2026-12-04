begin;
insert into auth.users (id, email, raw_user_meta_data)
values ('70707070-7070-4070-8070-707070707070', 'pre-migration@example.invalid', '{}');
set local role authenticated;
select set_config('request.jwt.claim.sub', '70707070-7070-4070-8070-707070707070', true);
do $$declare card uuid; rule uuid; begin
  insert into public.accounts (space_id, name, currency, account_type)
  select id, 'Pre-migration card', 'USD', 'credit_card' from public.financial_spaces
  where created_by = auth.uid() and kind = 'personal' returning id into card;
  rule := public.create_personal_benefit(card, 'Pre-migration rule', '{}', array[3]::smallint[],
    '2027-02-01', '2027-12-31', 3000, 100.10, 'USD', 'all', null, null, 'active');
  perform public.record_personal_transaction('card_purchase', card, null, 200, '2027-02-03', null, null, 'Pre-migration rule');
end$$;
commit;
