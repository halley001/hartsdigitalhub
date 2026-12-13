-- H@rts — payments: Stripe card payments in US dollars
--
-- WHY: the shop now takes card payments through Stripe Checkout, in USD
-- (api/pay/_stripe.js), instead of Mobile Money. Each payment row says which
-- provider holds it, and keeps the buyer's email from Stripe.
--
-- HOW TO RUN: paste into the Supabase SQL editor for the same project as
-- leads/payments and run it. Safe to re-run, and safe whether or not the old
-- payment-providers.sql was run; nothing is dropped except the old check.

alter table public.payments add column if not exists provider text;  -- 'stripe' (old rows: 'mtn', 'orange' or NULL)
alter table public.payments add column if not exists email    text;  -- buyer's email, from Stripe Checkout

-- New rows are in US dollars.
alter table public.payments alter column currency set default 'USD';

comment on column public.payments.reference is 'Stripe Checkout Session id (cs_…); Mobile Money id on old rows';
comment on column public.payments.amount    is 'Amount charged, in `currency` (USD for Stripe; XAF on old Mobile Money rows)';

alter table public.payments drop constraint if exists payments_provider_check;
alter table public.payments add constraint payments_provider_check
  check (provider is null or provider in ('stripe', 'mtn', 'orange')) not valid;

select column_name, data_type, column_default from information_schema.columns
where table_schema = 'public' and table_name = 'payments' and column_name in ('provider', 'email', 'currency');
