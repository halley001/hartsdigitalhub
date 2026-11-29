-- H@rts — payments: direct MTN and Orange Money
--
-- WHY: payments used to go through Campay. They now go straight to the two
-- operators (api/pay/_mtn.js, api/pay/_orange.js), and each payment row must
-- say which operator holds it and keep what that operator needs to check it.
--
-- HOW TO RUN: paste into the Supabase SQL editor for the same project as
-- leads/payments and run it. Safe to re-run; nothing is dropped. Old Campay
-- rows keep provider = NULL.

alter table public.payments add column if not exists provider          text;  -- 'mtn' | 'orange'
alter table public.payments add column if not exists provider_token    text;  -- Orange: notif_token, checked on its callback
alter table public.payments add column if not exists provider_order_id text;  -- Orange: our order_id, needed for its status query

-- `reference` now holds the operator's id for the payment:
--   MTN: the X-Reference-Id (we choose it; equals external_reference)
--   Orange: the pay_token
comment on column public.payments.reference is 'Operator payment id: MTN X-Reference-Id, Orange pay_token (Campay reference on old rows)';

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.payments'::regclass and conname = 'payments_provider_check') then
    alter table public.payments add constraint payments_provider_check
      check (provider is null or provider in ('mtn','orange')) not valid;
  end if;
end $$;

select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'payments' and column_name like 'provider%';
