-- H@rts — shop catalog: `products` (laptops and computer gadgets)
--
-- WHAT THIS POWERS
-- shop.html lists these rows (served by /api/services under `products`), and
-- api/pay/collect.js reads the price and stock from here, server-side, when a
-- buyer starts a Mobile Money payment. The browser never sends a price.
--
-- Services (packages, care plans) stay in `services` (schema.sql). Hardware
-- lives here because it needs things a service does not: stock, condition,
-- specs and a photo.
--
-- HOW TO RUN
-- Paste into the Supabase SQL editor for the same project as leads/payments and
-- run it. Safe to re-run: every step is guarded and nothing is dropped.
--
-- HOW TO ADD A PRODUCT
-- Supabase → Table editor → products → Insert row. Required: sku, name,
-- category, price_usd. Set stock to how many you have; active = false hides it.
-- The table starts EMPTY on purpose: add real items with real prices only.
-- A commented example is at the bottom of this file.

create table if not exists public.products (
  sku        text primary key,             -- e.g. 'lenovo-t480-i5-8-256'
  created_at timestamptz not null default now()
);

alter table public.products add column if not exists name        text;
alter table public.products add column if not exists category    text;             -- 'laptops' | 'accessories' | 'storage' | 'networking' | 'other'
alter table public.products add column if not exists description text;
alter table public.products add column if not exists specs       jsonb not null default '[]';  -- ["Intel Core i5-8350U", "8 GB RAM", "256 GB SSD"]
alter table public.products add column if not exists condition   text not null default 'new';  -- 'new' | 'refurbished' | 'used'
alter table public.products add column if not exists price_usd   numeric;          -- shown in USD; MTN or Orange charges the XAF equivalent
alter table public.products add column if not exists stock       int not null default 0;
alter table public.products add column if not exists image_url   text;             -- https URL or a path like /assets/shop/t480.jpg
alter table public.products add column if not exists sort_order  int not null default 0;
alter table public.products add column if not exists active      boolean not null default true;
alter table public.products add column if not exists updated_at  timestamptz not null default now();

create index if not exists products_list_idx on public.products (active, category, sort_order);

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.products'::regclass and conname = 'products_category_check') then
    alter table public.products add constraint products_category_check
      check (category in ('laptops','accessories','storage','networking','other')) not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.products'::regclass and conname = 'products_condition_check') then
    alter table public.products add constraint products_condition_check
      check (condition in ('new','refurbished','used')) not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.products'::regclass and conname = 'products_price_check') then
    alter table public.products add constraint products_price_check
      check (price_usd > 0 and stock >= 0) not valid;
  end if;
end $$;

-- Same trust model as services/leads/payments: RLS on, NO anon policies. Only
-- the service_role key (server-side, api/_supabase.js and api/pay/_lib.js)
-- reads or writes this table.
alter table public.products enable row level security;

-- ── payments: shop columns ─────────────────────────────────────────────────
-- A shop payment is a `payments` row with payment_type = 'product'; `package`
-- holds the product sku so existing reports keep working. Buyer name, city and
-- delivery address go on the linked `leads` row (source = 'shop').
alter table public.payments add column if not exists quantity        int;
alter table public.payments add column if not exists delivery_method text;   -- 'delivery' | 'pickup'
alter table public.payments add column if not exists stock_applied   boolean not null default false;

-- ── Stock decrement ────────────────────────────────────────────────────────
-- Called by the server once a payment is confirmed SUCCESSFUL by MTN or Orange. It is
-- idempotent per payment: it only applies when stock_applied is still false,
-- so a webhook retry and a status check racing each other subtract once.
create or replace function public.apply_payment_stock(p_external_reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sku text;
  v_qty int;
begin
  update public.payments
     set stock_applied = true
   where external_reference = p_external_reference
     and payment_type = 'product'
     and status = 'SUCCESSFUL'
     and stock_applied = false
  returning package, coalesce(quantity, 1) into v_sku, v_qty;

  if v_sku is not null then
    update public.products
       set stock = greatest(stock - v_qty, 0), updated_at = now()
     where sku = v_sku;
  end if;
end $$;

revoke all on function public.apply_payment_stock(text) from public, anon, authenticated;
grant execute on function public.apply_payment_stock(text) to service_role;

-- ── Example row (do not run as-is: fake product, fake price) ───────────────
-- insert into public.products (sku, name, category, description, specs, condition, price_usd, stock, image_url, sort_order)
-- values ('example-laptop', 'Example Laptop 14"', 'laptops',
--   'One line on who it suits.',
--   '["Intel Core i5", "8 GB RAM", "256 GB SSD", "14-inch screen"]',
--   'refurbished', 199, 2, null, 1);   -- 199 and 2 are placeholders: use your real price and stock

-- ── Verify ─────────────────────────────────────────────────────────────────
select sku, name, category, price_usd, stock, active from public.products order by category, sort_order;
