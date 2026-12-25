-- ============================================================
-- VEKTORA FINANCE — Upgrade book_closings ke rentang tanggal fleksibel
-- (start_date s.d. cutoff_date, tidak terikat 1 bulan kalender).
-- Jalankan di Supabase SQL Editor bila sebelumnya sudah menjalankan
-- migration-book-closings.sql.
-- ============================================================

alter table public.book_closings
  add column if not exists start_date date;

-- Backfill start_date untuk baris lama yang masih memakai YYYY-MM
update public.book_closings
set start_date = to_date(period || '-01', 'YYYY-MM-DD')
where start_date is null
  and period ~ '^\d{4}-\d{2}$';

update public.book_closings
set start_date = cutoff_date
where start_date is null;

alter table public.book_closings
  alter column start_date set not null;

-- Hapus constraint lama yang memaksa format YYYY-MM & unique (brand_id, period)
alter table public.book_closings
  drop constraint if exists book_closings_period_check;

alter table public.book_closings
  drop constraint if exists book_closings_brand_id_period_key;

create index if not exists idx_book_closings_brand_dates
  on public.book_closings (brand_id, cutoff_date desc, start_date desc);

-- Perbarui trigger pengunci agar mengecek rentang start_date .. cutoff_date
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
