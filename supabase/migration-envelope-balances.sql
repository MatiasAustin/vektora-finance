-- ============================================================
-- VEKTORA FINANCE — Fitur Saldo Amplop (Envelope Balance)
-- 1. retained_earnings_usages: pemakaian laba ditahan tercatat
-- 2. book_closing_reserve_transfers: checklist pisah uang saat tutup buku
-- Aman dijalankan ulang (idempotent).
-- ============================================================

create table if not exists public.retained_earnings_usages (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  amount numeric(18,2) not null check (amount > 0),
  usage_date date not null,
  reason text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now()
);

create index if not exists idx_retained_usages_brand
  on public.retained_earnings_usages (brand_id, usage_date desc);

alter table public.retained_earnings_usages enable row level security;

drop policy if exists "read retained usages" on public.retained_earnings_usages;
create policy "read retained usages" on public.retained_earnings_usages
  for select using (public.current_user_role() in ('admin', 'management', 'komisaris', 'investor'));

drop policy if exists "write retained usages" on public.retained_earnings_usages;
create policy "write retained usages" on public.retained_earnings_usages
  for all using (public.current_user_role() in ('admin', 'management'));

create table if not exists public.book_closing_reserve_transfers (
  book_closing_id uuid primary key references public.book_closings(id) on delete cascade,
  brand_id uuid not null references public.brands(id) on delete cascade,
  transferred boolean not null default false,
  transferred_at timestamptz,
  transferred_by_name text,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists idx_closing_reserve_brand
  on public.book_closing_reserve_transfers (brand_id, transferred);

alter table public.book_closing_reserve_transfers enable row level security;

drop policy if exists "read reserve transfers" on public.book_closing_reserve_transfers;
create policy "read reserve transfers" on public.book_closing_reserve_transfers
  for select using (public.current_user_role() in ('admin', 'management', 'komisaris', 'investor'));

drop policy if exists "write reserve transfers" on public.book_closing_reserve_transfers;
create policy "write reserve transfers" on public.book_closing_reserve_transfers
  for all using (public.current_user_role() in ('admin', 'management'));
