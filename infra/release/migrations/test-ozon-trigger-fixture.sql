-- Disposable CI only. Function logic transcribed from operator report;
-- formatting differs from the original imported definitions.
CREATE TABLE public.products (id uuid PRIMARY KEY, is_discontinued boolean);
CREATE TABLE public.ozon_fbo_replenishment_runs (
    id uuid PRIMARY KEY, status text NOT NULL, pairs_with_need bigint, total_need_units bigint
);
CREATE TABLE public.ozon_fbo_replenishment_items (
    id uuid PRIMARY KEY, calculation_run_id uuid NOT NULL REFERENCES public.ozon_fbo_replenishment_runs(id),
    product_id uuid NOT NULL REFERENCES public.products(id),
    calculated_need integer, calculated_need_raw integer, needs_supply boolean
);
CREATE FUNCTION public.ozon_fbo_replenishment_item_before_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_discontinued boolean:=false;
begin
 if new.calculated_need_raw is null then new.calculated_need_raw:=new.calculated_need; end if;
 select coalesce(p.is_discontinued,false) into v_discontinued
 from public.products p where p.id=new.product_id;
 if v_discontinued then
   new.calculated_need:=0;
   new.needs_supply:=false;
 end if;
 return new;
end;
$function$;
CREATE FUNCTION public.ozon_fbo_replenishment_run_before_finish()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
begin
 if new.status='success' and old.status is distinct from new.status then
   select count(*) filter(where i.calculated_need>0),
          coalesce(sum(i.calculated_need) filter(where i.calculated_need>0),0)::bigint
     into new.pairs_with_need,new.total_need_units
   from public.ozon_fbo_replenishment_items i
   where i.calculation_run_id=new.id;
 end if;
 return new;
end;
$function$;
GRANT EXECUTE ON FUNCTION public.ozon_fbo_replenishment_item_before_write(),
    public.ozon_fbo_replenishment_run_before_finish() TO PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER ozon_fbo_replenishment_item_before_write_trg
BEFORE INSERT OR UPDATE OF calculated_need, product_id ON public.ozon_fbo_replenishment_items
FOR EACH ROW EXECUTE FUNCTION public.ozon_fbo_replenishment_item_before_write();
CREATE TRIGGER ozon_fbo_replenishment_run_before_finish_trg
BEFORE UPDATE OF status ON public.ozon_fbo_replenishment_runs
FOR EACH ROW EXECUTE FUNCTION public.ozon_fbo_replenishment_run_before_finish();
GRANT SELECT, INSERT, UPDATE ON public.ozon_fbo_replenishment_runs, public.ozon_fbo_replenishment_items TO service_role;
