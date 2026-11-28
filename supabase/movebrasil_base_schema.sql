-- =================================================================================
-- MoveBrasil Mobilidade - schema BASE (rodar ANTES de supabase/migrations/*.sql)
-- =================================================================================
-- O app herdou do ChegoJá apenas migrations incrementais; as tabelas-base nunca
-- foram versionadas. Este arquivo recria o schema `movebrasil` do zero a partir
-- do que o código (types.ts, services/*, components/*) e as migrations esperam.
-- Idempotente: pode rodar de novo sem quebrar.
-- =================================================================================

create extension if not exists pgcrypto;
create extension if not exists "uuid-ossp";
create extension if not exists pg_cron;

create schema if not exists movebrasil;

grant usage on schema movebrasil to anon, authenticated, service_role;
alter default privileges in schema movebrasil grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema movebrasil grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema movebrasil grant execute on functions to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------
-- admin (mesma definição de migrations/20260801_admin_auth.sql, antecipada aqui
-- porque as policies base abaixo já usam movebrasil.is_admin())
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.admin_users (
    user_id    uuid primary key references auth.users(id) on delete cascade,
    note       text,
    created_at timestamptz not null default now()
);
alter table movebrasil.admin_users enable row level security;

create or replace function movebrasil.is_admin()
returns boolean language sql stable security definer
set search_path = movebrasil, public
as $fn$
    select exists (select 1 from movebrasil.admin_users where user_id = auth.uid());
$fn$;

-- ---------------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.profiles (
    id uuid primary key default gen_random_uuid(),
    username text not null,
    full_name text,
    phone text,
    password text,
    role text not null check (role in ('client','driver','admin')),
    status text not null default 'offline',
    is_approved boolean default false,
    subscription_expires_at timestamptz,
    avatar_url text,
    vehicle_model text,
    vehicle_plate text,
    vehicle_color text,
    vehicle_type text,
    lat double precision,
    lng double precision,
    location_updated_at timestamptz,
    unread_count integer default 0,
    is_pip_active boolean default false,
    wallet_coins numeric default 0,
    financial_balance numeric default 0,
    pix_key text,
    whatsapp text,
    cpf text,
    address_street text,
    address_number text,
    address_neighborhood text,
    address_city text,
    address_zip text,
    email text,
    doc_cnh_url text,
    doc_address_proof_url text,
    work_city text,
    created_at timestamptz not null default now(),
    updated_at timestamptz default now()
);
create index if not exists profiles_phone_idx on movebrasil.profiles(phone);
create index if not exists profiles_role_status_idx on movebrasil.profiles(role, status);

-- ---------------------------------------------------------------------------------
-- messages
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.messages (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid not null,
    receiver_id uuid not null,
    content text,
    media_url text,
    media_type text check (media_type in ('text','audio','image','location')),
    is_read boolean default false,
    created_at timestamptz not null default now()
);
create index if not exists messages_pair_idx on movebrasil.messages(sender_id, receiver_id);
create index if not exists messages_receiver_idx on movebrasil.messages(receiver_id, is_read);

-- ---------------------------------------------------------------------------------
-- app_settings (linha única)
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.app_settings (
    id uuid primary key default gen_random_uuid(),
    car_base_price numeric default 5.0,
    car_price_km numeric default 2.5,
    car_price_min numeric default 0.5,
    car_start_distance_limit numeric default 0,
    car_price_per_minute numeric default 0,
    moto_base_price numeric default 3.5,
    moto_price_km numeric default 1.8,
    moto_price_min numeric default 0.3,
    moto_start_distance_limit numeric default 0,
    moto_price_per_minute numeric default 0,
    night_car_base_price numeric default 7.0,
    night_car_price_km numeric default 3.5,
    night_car_price_min numeric default 0.7,
    night_moto_base_price numeric default 5.0,
    night_moto_price_km numeric default 2.5,
    night_moto_price_min numeric default 0.5,
    dawn_car_base_price numeric default 10.0,
    dawn_car_price_km numeric default 4.5,
    dawn_car_price_min numeric default 1.0,
    dawn_moto_base_price numeric default 7.5,
    dawn_moto_price_km numeric default 3.5,
    dawn_moto_price_min numeric default 0.8,
    night_start_time text default '19:00',
    night_end_time text default '23:59',
    dawn_start_time text default '00:00',
    dawn_end_time text default '05:00',
    marquee_text text default 'BEM-VINDO AO MOVEBRASIL MOBILIDADE!',
    car_icon_url text,
    moto_icon_url text,
    car_name text default 'MoveBrasil Carro',
    car_description text,
    moto_name text default 'MoveBrasil Moto',
    moto_description text,
    coin_value_brl numeric default 1.0,
    efi_client_id text,
    efi_client_secret text,
    efi_pix_key text,
    efi_account_code text,
    official_whatsapp text,
    updated_at timestamptz default now()
);
insert into movebrasil.app_settings default values
on conflict do nothing;
delete from movebrasil.app_settings a using movebrasil.app_settings b
 where a.ctid > b.ctid;  -- garante linha única se rodar 2x

-- ---------------------------------------------------------------------------------
-- bingo
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.bingo_settings (
    id uuid primary key default gen_random_uuid(),
    prize_image text,
    prize_description text,
    youtube_link text,
    drawn_numbers jsonb default '[]'::jsonb,
    is_active boolean default true
);
insert into movebrasil.bingo_settings (prize_image, prize_description, youtube_link, drawn_numbers)
select 'https://placehold.co/600x400/png?text=Pr%C3%AAmio', 'Prêmio Surpresa MoveBrasil', '', '[]'::jsonb
where not exists (select 1 from movebrasil.bingo_settings);

create table if not exists movebrasil.bingo_cards (
    id uuid primary key default gen_random_uuid(),
    user_id uuid unique references movebrasil.profiles(id) on delete cascade,
    numbers jsonb not null,
    created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------
-- broadcasts / notifications
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.broadcasts (
    id uuid primary key default gen_random_uuid(),
    title text not null,
    message text not null,
    target_role text not null,
    created_at timestamptz not null default now()
);

create table if not exists movebrasil.notifications (
    id uuid primary key default gen_random_uuid(),
    title text,
    body text,
    target_role text,
    target_user_id uuid references movebrasil.profiles(id) on delete set null,
    sent_by uuid references movebrasil.profiles(id) on delete set null,
    created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------
-- planos / assinaturas
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.driver_plans (
    id text primary key,
    title text not null,
    description text,
    price numeric not null,
    days integer not null,
    created_at timestamptz not null default now()
);
insert into movebrasil.driver_plans (id, title, description, price, days) values
  ('plan_24h', 'Plano Diário',    'Acesso total por 24 horas', 10.00, 1),
  ('plan_7d',  'Plano Semanal',   'Acesso total por 7 dias',   33.00, 7),
  ('plan_15d', 'Plano Quinzenal', 'Acesso total por 15 dias',  66.00, 15),
  ('plan_30d', 'Plano Mensal',    'Acesso total por 30 dias', 100.00, 30)
on conflict (id) do nothing;

create table if not exists movebrasil.subscriptions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references movebrasil.profiles(id) on delete cascade,
    plan_id text references movebrasil.driver_plans(id),
    start_date date default current_date,
    next_billing_date date,
    active boolean default true,
    created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------
-- banners / cupons
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.banners (
    id uuid primary key default gen_random_uuid(),
    image_url text not null,
    link_url text,
    active boolean default true,
    "order" integer default 0,
    created_at timestamptz not null default now()
);

create table if not exists movebrasil.coupons (
    id uuid primary key default gen_random_uuid(),
    image_url text,
    discount_value numeric not null default 0,
    vehicle_type text default 'all',
    total_quantity integer not null default 0,
    used_quantity integer not null default 0,
    is_active boolean default true,
    created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------
-- rides
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.rides (
    id uuid primary key default gen_random_uuid(),
    client_id uuid references movebrasil.profiles(id) on delete set null,
    driver_id uuid references movebrasil.profiles(id) on delete set null,
    status text not null default 'searching',
    payment_status text default 'pending',
    vehicle_type text,
    origin_lat double precision,
    origin_lng double precision,
    origin_address text,
    destination_lat double precision,
    destination_lng double precision,
    destination_address text,
    estimated_price numeric,
    final_price numeric,
    estimated_time numeric,
    distance_km numeric,
    ignored_drivers uuid[] default '{}',
    is_broadcast boolean default false,
    is_direct boolean default false,
    is_delivery boolean default false,
    last_driver_offered_at timestamptz,
    current_notified_driver_id uuid,
    notification_sent_at timestamptz,
    notification_timeout_seconds integer default 20,
    notification_attempts jsonb default '[]'::jsonb,
    coupon_id uuid references movebrasil.coupons(id) on delete set null,
    discount_amount numeric default 0,
    payment_method text,
    coins_used numeric default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists rides_status_idx on movebrasil.rides(status);
create index if not exists rides_driver_idx on movebrasil.rides(driver_id);
create index if not exists rides_client_idx on movebrasil.rides(client_id);

create or replace function movebrasil.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end; $$;
drop trigger if exists rides_touch_updated_at on movebrasil.rides;
create trigger rides_touch_updated_at before update on movebrasil.rides
  for each row execute function movebrasil.touch_updated_at();

-- ---------------------------------------------------------------------------------
-- loja / carteira / saques / pagamentos
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.store_products (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    description text,
    price_brl numeric default 0,
    price_coins numeric default 0,
    image_url text,
    stock integer default 0,
    active boolean default true,
    created_at timestamptz not null default now()
);

create table if not exists movebrasil.store_orders (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references movebrasil.profiles(id) on delete cascade,
    product_id uuid references movebrasil.store_products(id) on delete set null,
    status text default 'pending',
    payment_method text,
    amount_coins numeric default 0,
    amount_money numeric default 0,
    created_at timestamptz not null default now(),
    delivered_at timestamptz
);

create table if not exists movebrasil.wallet_transactions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references movebrasil.profiles(id) on delete cascade,
    type text not null,
    amount_coins numeric default 0,
    amount_money numeric default 0,
    description text,
    created_at timestamptz not null default now()
);
create index if not exists wallet_tx_user_idx on movebrasil.wallet_transactions(user_id);

create table if not exists movebrasil.payment_requests (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references movebrasil.profiles(id) on delete cascade,
    amount_money numeric default 0,
    amount_coins numeric default 0,
    pix_key text,
    status text not null default 'pending',
    type text not null default 'driver_payout',
    admin_note text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists movebrasil.efi_payments (
    id text primary key,
    type text,
    efi_id text,
    reference text,
    status text,
    raw_status text,
    amount numeric,
    user_id uuid,
    plan_id text,
    product_id text,
    created_at timestamptz not null default now(),
    updated_at timestamptz default now()
);
create index if not exists efi_payments_reference_idx on movebrasil.efi_payments(reference);

-- ---------------------------------------------------------------------------------
-- push tokens / histórico de endereços
-- ---------------------------------------------------------------------------------
create table if not exists movebrasil.push_tokens (
    id uuid primary key default gen_random_uuid(),
    user_id uuid unique references movebrasil.profiles(id) on delete cascade,
    token text not null,
    platform text,
    created_at timestamptz not null default now(),
    updated_at timestamptz default now()
);

create table if not exists movebrasil.address_history (
    id uuid primary key default gen_random_uuid(),
    address text not null unique,
    lat double precision,
    lng double precision,
    usage_count integer not null default 1,
    last_used_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------
-- Grants para as tabelas já existentes (default privileges só valem p/ futuras)
-- ---------------------------------------------------------------------------------
grant all on all tables in schema movebrasil to anon, authenticated, service_role;
grant all on all sequences in schema movebrasil to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------
-- RLS base. As migrations seguintes endurecem tabela a tabela (admin, bingo,
-- payment_requests, coupons, app_settings, profiles, messages...).
-- ---------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['profiles','messages','app_settings','bingo_settings','bingo_cards',
    'broadcasts','notifications','driver_plans','subscriptions','banners','coupons','rides',
    'store_products','store_orders','wallet_transactions','payment_requests','efi_payments',
    'push_tokens','address_history']
  loop
    execute format('alter table movebrasil.%I enable row level security', t);
  end loop;
end $$;

-- leitura pública
drop policy if exists profiles_public_read on movebrasil.profiles;
create policy profiles_public_read on movebrasil.profiles for select using (true);
drop policy if exists profiles_self_update on movebrasil.profiles;
create policy profiles_self_update on movebrasil.profiles for update using (true) with check (true);

drop policy if exists messages_read on movebrasil.messages;
create policy messages_read on movebrasil.messages for select using (true);
drop policy if exists messages_insert on movebrasil.messages;
create policy messages_insert on movebrasil.messages for insert with check (true);

drop policy if exists app_settings_read on movebrasil.app_settings;
create policy app_settings_read on movebrasil.app_settings for select using (true);

drop policy if exists broadcasts_read on movebrasil.broadcasts;
create policy broadcasts_read on movebrasil.broadcasts for select using (true);
drop policy if exists broadcasts_admin_write on movebrasil.broadcasts;
create policy broadcasts_admin_write on movebrasil.broadcasts for all using (true) with check (true);

drop policy if exists notifications_all on movebrasil.notifications;
create policy notifications_all on movebrasil.notifications for all using (true) with check (true);

drop policy if exists driver_plans_read on movebrasil.driver_plans;
create policy driver_plans_read on movebrasil.driver_plans for select using (true);

drop policy if exists subscriptions_all on movebrasil.subscriptions;
create policy subscriptions_all on movebrasil.subscriptions for all using (true) with check (true);

drop policy if exists banners_read on movebrasil.banners;
create policy banners_read on movebrasil.banners for select using (true);

drop policy if exists coupons_select on movebrasil.coupons;
create policy coupons_select on movebrasil.coupons for select using (true);

drop policy if exists rides_all on movebrasil.rides;
create policy rides_all on movebrasil.rides for all using (true) with check (true);

drop policy if exists store_products_read on movebrasil.store_products;
create policy store_products_read on movebrasil.store_products for select using (true);
drop policy if exists store_products_admin_write on movebrasil.store_products;
create policy store_products_admin_write on movebrasil.store_products for all using (movebrasil.is_admin()) with check (movebrasil.is_admin());

drop policy if exists store_orders_all on movebrasil.store_orders;
create policy store_orders_all on movebrasil.store_orders for all using (true) with check (true);

drop policy if exists wallet_tx_read on movebrasil.wallet_transactions;
create policy wallet_tx_read on movebrasil.wallet_transactions for select using (true);
drop policy if exists wallet_tx_insert on movebrasil.wallet_transactions;
create policy wallet_tx_insert on movebrasil.wallet_transactions for insert with check (true);

drop policy if exists push_tokens_all on movebrasil.push_tokens;
create policy push_tokens_all on movebrasil.push_tokens for all using (true) with check (true);

-- efi_payments e address_history: sem policy (só service_role / RPCs SECURITY DEFINER)
grant all on movebrasil.efi_payments to service_role;

-- ---------------------------------------------------------------------------------
-- Storage: bucket de mídia do chat/uploads
-- ---------------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('chat-media', 'chat-media', true)
on conflict (id) do nothing;

drop policy if exists "movebrasil chat-media upload" on storage.objects;
create policy "movebrasil chat-media upload" on storage.objects
  for insert to anon, authenticated with check (bucket_id = 'chat-media');
drop policy if exists "movebrasil chat-media read" on storage.objects;
create policy "movebrasil chat-media read" on storage.objects
  for select using (bucket_id = 'chat-media');
