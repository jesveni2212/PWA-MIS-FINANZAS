begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '70707070-7070-4070-8070-707070707070', true);
do $$begin
  if not exists (select 1 from public.personal_benefits where merchant_name = 'Pre-migration rule' and cap_period = 'validity')
    or not exists (select 1 from public.personal_benefit_applications a join public.personal_benefits b on b.id = a.benefit_id
      where b.merchant_name = 'Pre-migration rule' and a.original_benefit_id = a.benefit_id
        and a.estimated_rebate = 30.03 and a.eligible_purchase_amount = 100.10) then
    raise exception 'Migration changed the period or lost a pre-existing application';
  end if;
end$$;
reset role;
delete from public.financial_spaces where created_by = '70707070-7070-4070-8070-707070707070';
delete from auth.users where id = '70707070-7070-4070-8070-707070707070';
commit;
