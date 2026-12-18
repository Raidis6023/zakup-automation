BEGIN;

-- The server derives p_actor_id from the authenticated session after checking
-- procurement access. Never expose an actor-selecting RPC to browser roles.
CREATE OR REPLACE FUNCTION public.delete_procurement_draft(p_order_id uuid, p_actor_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.ved_orders
   WHERE id = p_order_id AND created_by_user_id = p_actor_id
     AND preparation_department = 'procurement' AND workflow_status = 'draft'
     AND first_sent_to_ved_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Some installations have a restrictive FK on items. Both writes must
  -- roll back together if any other reference prevents removal of the draft.
  DELETE FROM public.ved_order_items WHERE ved_order_id = p_order_id;
  DELETE FROM public.ved_orders WHERE id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft deletion failed'; END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_procurement_draft(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_procurement_draft(uuid, uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
