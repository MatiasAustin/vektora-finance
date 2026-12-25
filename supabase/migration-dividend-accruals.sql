-- ============================================================
-- VEKTORA FINANCE — Tabel dividend_accruals (hak dividen tercatat per tutup buku)
-- Dividen dicatat sebagai accrual ("tercatat") setiap kali tutup buku dibuat,
-- lalu dicairkan sekaligus 1x per tahun ("cair").
-- Aman dijalankan ulang (idempotent).
-- ============================================================

create table if not exists public.dividend_accruals (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  book_closing_id uuid references public.book_closings(id) on delete set null,
  fiscal_year integer not null,
  period text not null,
  start_date date,
  cutoff_date date not null,
  recipient_name text not null,
  profile_id uuid references public.profiles(id) on delete set null,
  employee_id uuid references public.employees(id) on delete set null,
  pct_of_dividend numeric(6,2) not null,
  amount numeric(18,2) not null,
  status text not null default 'tercatat' check (status in ('tercatat', 'cair')),
  paid_at timestamptz,
  payout_transaction_id uuid references public.transactions(id) on delete set null,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists idx_div_accrual_brand_year
  on public.dividend_accruals (brand_id, fiscal_year, status);

create index if not exists idx_div_accrual_closing
  on public.dividend_accruals (book_closing_id);

alter table public.dividend_accruals enable row level security;

drop policy if exists "read dividend accruals" on public.dividend_accruals;
create policy "read dividend accruals" on public.dividend_accruals
  for select using (public.current_user_role() in ('admin', 'management', 'komisaris', 'investor'));

drop policy if exists "write dividend accruals" on public.dividend_accruals;
create policy "write dividend accruals" on public.dividend_accruals
  for all using (public.current_user_role() in ('admin', 'management'));
