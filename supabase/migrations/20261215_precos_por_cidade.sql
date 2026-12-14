-- Preço por cidade + nome de cidade padronizado.
--
-- city_pricing: o admin cadastra uma cidade (centro + raio) e, para cada
-- categoria de veículo, os preços que valem ali. Campo vazio (null) = usa o
-- preço padrão da categoria. Corrida cuja partida fica dentro do raio de uma
-- cidade usa os preços dela; fora de qualquer cidade, os padrões.

create table if not exists chegoja.city_pricing (
    id uuid primary key default gen_random_uuid(),
    city_name text not null,
    center_lat double precision not null,
    center_lng double precision not null,
    radius_km numeric not null default 20 check (radius_km > 0 and radius_km <= 200),
    category_slug text not null,
    base_price numeric,
    price_km numeric,
    price_min_fare numeric,
    price_per_minute numeric,
    start_distance_limit numeric,
    night_base_price numeric,
    night_price_km numeric,
    night_price_min_fare numeric,
    night_price_per_minute numeric,
    dawn_base_price numeric,
    dawn_price_km numeric,
    dawn_price_min_fare numeric,
    dawn_price_per_minute numeric,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists city_pricing_city_category
    on chegoja.city_pricing (lower(city_name), category_slug);

alter table chegoja.city_pricing enable row level security;

drop policy if exists city_pricing_read on chegoja.city_pricing;
create policy city_pricing_read on chegoja.city_pricing for select using (true);

drop policy if exists city_pricing_admin_write on chegoja.city_pricing;
create policy city_pricing_admin_write on chegoja.city_pricing for all
    using (chegoja.is_admin()) with check (chegoja.is_admin());

revoke all on chegoja.city_pricing from anon, authenticated;
grant select on chegoja.city_pricing to anon, authenticated;
grant insert, update, delete on chegoja.city_pricing to authenticated;

create or replace function chegoja.touch_city_pricing() returns trigger
language plpgsql as $$
begin
    new.updated_at := now();
    return new;
end $$;

drop trigger if exists city_pricing_touch on chegoja.city_pricing;
create trigger city_pricing_touch before update on chegoja.city_pricing
    for each row execute function chegoja.touch_city_pricing();

-- ---------------------------------------------------------------------------
-- Nome de cidade padronizado ("crateus ce", "Crateús - CE" -> "Crateús")
-- ---------------------------------------------------------------------------
create or replace function chegoja.clean_city(p text) returns text
language sql immutable as $$
    select nullif(
        replace(replace(replace(replace(replace(replace(
            initcap(
                regexp_replace(
                    regexp_replace(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')),
                        '\s*[-/,]?\s*\m(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$', '', 'i'),
                    '\s+$', '')
            ),
            ' De ', ' de '), ' Da ', ' da '), ' Do ', ' do '), ' Das ', ' das '), ' Dos ', ' dos '), ' E ', ' e '),
        '')
$$;

create or replace function chegoja.profiles_clean_city() returns trigger
language plpgsql as $$
begin
    new.work_city := chegoja.clean_city(new.work_city);
    new.address_city := chegoja.clean_city(new.address_city);
    return new;
end $$;

drop trigger if exists profiles_clean_city on chegoja.profiles;
create trigger profiles_clean_city before insert or update of work_city, address_city on chegoja.profiles
    for each row execute function chegoja.profiles_clean_city();

-- Limpa os nomes já gravados.
update chegoja.profiles
   set work_city = chegoja.clean_city(work_city),
       address_city = chegoja.clean_city(address_city)
 where work_city is distinct from chegoja.clean_city(work_city)
    or address_city is distinct from chegoja.clean_city(address_city);

-- Mesma cidade com e sem acento ("Crateus" e "Crateús"): fica a grafia com
-- acento mais usada.
with nomes as (
    select c, translate(lower(c), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') k, count(*) n
      from (select work_city c from chegoja.profiles union all select address_city from chegoja.profiles) t
     where c is not null group by 1
), melhor as (
    select distinct on (k) k, c
      from nomes
     order by k, (c <> translate(c, 'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÉÊÍÓÔÕÚÇ', 'aaaaaeeeeiiiiooooouuuucAAAAEEIOOOUC')) desc, n desc
)
update chegoja.profiles p
   set work_city = coalesce((select m.c from melhor m where m.k = translate(lower(p.work_city), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')), p.work_city),
       address_city = coalesce((select m.c from melhor m where m.k = translate(lower(p.address_city), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')), p.address_city)
 where p.work_city is not null or p.address_city is not null;