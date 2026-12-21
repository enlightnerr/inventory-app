-- Tablet Inventory MVP: Supabase schema
-- Run in the Supabase SQL editor (or `supabase db push`). Safe to re-run.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),   -- client may supply it (offline create)
  sku text unique not null,
  name text not null,
  barcode text,
  location text default 'MAIN',
  quantity integer not null default 0,
  reorder_point integer not null default 10,
  version integer not null default 1,
  updated_at timestamptz not null default now(),   -- always server time (see trigger)
  deleted_at timestamptz                           -- soft delete
);

create index if not exists items_updated_at_idx on public.items (updated_at);
create index if not exists items_barcode_idx on public.items (barcode);

create table if not exists public.stock_movements (
  id uuid primary key,                             -- client-generated, idempotency key
  item_id uuid references public.items(id),
  delta integer not null,
  reason text check (reason in ('receive', 'pick', 'adjust')),
  device_id text,
  created_at timestamptz not null default now(),   -- when it happened (device clock)
  received_at timestamptz not null default now()   -- when the server got it (sync watermark)
);

create index if not exists stock_movements_received_at_idx on public.stock_movements (received_at);
create index if not exists stock_movements_item_idx on public.stock_movements (item_id);

-- ---------------------------------------------------------------------------
-- Triggers on items
-- ---------------------------------------------------------------------------

-- Inserts: server owns updated_at/version.
create or replace function public.items_before_insert()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.version := 1;
  return new;
end $$;

-- Updates: bump version + updated_at. Quantity can only change through
-- stock_movements (the movement trigger sets a transaction-local flag).
-- Soft delete time is stamped by the server; a delete cannot be undone by a
-- stale client write that sends deleted_at = null.
create or replace function public.items_before_update()
returns trigger language plpgsql as $$
begin
  if new.quantity is distinct from old.quantity
     and coalesce(current_setting('inventory.applying_movement', true), '') <> 'on' then
    new.quantity := old.quantity;
  end if;

  if old.deleted_at is null and new.deleted_at is not null then
    new.deleted_at := now();
  elsif old.deleted_at is not null then
    new.deleted_at := old.deleted_at;
  end if;

  new.id := old.id;
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists items_before_insert on public.items;
create trigger items_before_insert before insert on public.items
  for each row execute function public.items_before_insert();

drop trigger if exists items_before_update on public.items;
create trigger items_before_update before update on public.items
  for each row execute function public.items_before_update();

-- ---------------------------------------------------------------------------
-- Triggers on stock_movements
-- ---------------------------------------------------------------------------

create or replace function public.movements_before_insert()
returns trigger language plpgsql as $$
begin
  new.received_at := now();
  return new;
end $$;

-- Apply the delta to the item. Runs only for rows actually inserted, so an
-- `insert ... on conflict (id) do nothing` with a repeated id is a no-op.
create or replace function public.movements_after_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('inventory.applying_movement', 'on', true);
  update public.items set quantity = quantity + new.delta where id = new.item_id;
  perform set_config('inventory.applying_movement', 'off', true);
  return new;
end $$;

drop trigger if exists movements_before_insert on public.stock_movements;
create trigger movements_before_insert before insert on public.stock_movements
  for each row execute function public.movements_before_insert();

drop trigger if exists movements_after_insert on public.stock_movements;
create trigger movements_after_insert after insert on public.stock_movements
  for each row execute function public.movements_after_insert();

-- Movements are an append-only ledger.
create or replace function public.movements_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'stock_movements is append-only';
end $$;

drop trigger if exists movements_no_update on public.stock_movements;
create trigger movements_no_update before update or delete on public.stock_movements
  for each row execute function public.movements_immutable();

-- ---------------------------------------------------------------------------
-- Row-level security: authenticated users read/write, anonymous nothing.
-- No DELETE policy and no DELETE grant: the app can never hard-delete.
-- ---------------------------------------------------------------------------

alter table public.items enable row level security;
alter table public.stock_movements enable row level security;

revoke all on public.items, public.stock_movements from anon;
revoke delete, truncate on public.items, public.stock_movements from authenticated;
grant select, insert, update on public.items to authenticated;
grant select, insert on public.stock_movements to authenticated;

drop policy if exists items_select on public.items;
drop policy if exists items_insert on public.items;
drop policy if exists items_update on public.items;
create policy items_select on public.items for select to authenticated using (true);
create policy items_insert on public.items for insert to authenticated with check (true);
create policy items_update on public.items for update to authenticated using (true) with check (true);

drop policy if exists movements_select on public.stock_movements;
drop policy if exists movements_insert on public.stock_movements;
create policy movements_select on public.stock_movements for select to authenticated using (true);
create policy movements_insert on public.stock_movements for insert to authenticated with check (true);
