begin;

alter table public.yandex_promotion_jobs add column if not exists warning jsonb;
alter table public.yandex_promotion_daily alter column expense drop not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.yandex_promotion_daily'::regclass
      and conname = 'yandex_promotion_daily_sales_expense'
  ) then
    alter table public.yandex_promotion_daily
      add constraint yandex_promotion_daily_sales_expense
      check (kind = 'shows' or expense is not null);
  end if;
end
$$;

notify pgrst, 'reload schema';
commit;
