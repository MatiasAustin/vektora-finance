-- ============================================================
-- VEKTORA FINANCE — Tutup Buku Fleksibel (book_closings)
-- Menyimpan snapshot permanen per brand & rentang tanggal
-- (start_date s.d. cutoff_date) dan mengunci transaksi di rentang tersebut.
-- ============================================================

create table if not exists public.book_closings (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  period text not null,
  start_date date not null,
  cutoff_date date not null,
  income numeric(18,2) not null default 0,
  expense numeric(18,2) not null default 0,
  debt_paid numeric(18,2) not null default 0,
  fee_paid numeric(18,2) not null default 0,
  belum_reimburse numeric(18,2) not null default 0,
  operating_profit numeric(18,2) not null default 0,
  net_cash numeric(18,2) not null default 0,
  dividend_amount numeric(18,2) not null default 0,
  management_fee_amount numeric(18,2) not null default 0,
  retained_amount numeric(18,2) not null default 0,
  payroll_total numeric(18,2) not null default 0,
  fee_split_snapshot jsonb not null default '{}'::jsonb,
  notes text,
  closed_at timestamptz not null default now(),
  closed_by uuid references auth.users(id) on delete set null,
  closed_by_name text
);

create index if not exists idx_book_closings_brand_dates
  on public.book_closings (brand_id, cutoff_date desc, start_date desc);

alter table public.book_closings enable row level security;

drop policy if exists "book_closings read" on public.book_closings;
create policy "book_closings read" on public.book_closings
  for select using (public.current_user_role() in ('admin', 'management', 'komisaris', 'investor'));

drop policy if exists "book_closings write" on public.book_closings;
create policy "book_closings write" on public.book_closings
  for all using (public.current_user_role() in ('admin', 'management'));

-- Trigger pengunci di level database: tolak INSERT / UPDATE / DELETE pada
-- public.transactions jika tanggal transaksi masuk ke rentang tutup buku.
create or replace function public.prevent_closed_period_transaction()
returns trigger
language plpgsql
as $$
declare
  target_brand uuid;
  target_date date;
  closed_rec record;
begin
  target_brand := coalesce(NEW.brand_id, OLD.brand_id);
  target_date := coalesce(NEW.txn_date, OLD.txn_date);

  select period, start_date, cutoff_date
    into closed_rec
  from public.book_closings
  where brand_id = target_brand
    and target_date >= coalesce(start_date, to_date(period || '-01', 'YYYY-MM-DD'))
    and target_date <= cutoff_date
  limit 1;

  if found then
    raise exception 'Periode % (% s.d. %) sudah tutup buku. Transaksi tidak dapat diubah.',
      closed_rec.period, closed_rec.start_date, closed_rec.cutoff_date;
  end if;

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_prevent_closed_period_txn on public.transactions;
create trigger trg_prevent_closed_period_txn
  before insert or update or delete on public.transactions
  for each row execute function public.prevent_closed_period_transaction();
