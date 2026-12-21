-- El historial de una regla de PRODUCTO se anota con el laboratorio del
-- producto en ese momento: así el historial de un laboratorio ve sus
-- excepciones («Precio propio confirmado», «Alineado»). Más el relleno.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.precio_reglas_anotar()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_por uuid := coalesce(public.auth_employee_id(),
                         CASE WHEN TG_OP = 'DELETE' THEN OLD.actualizado_por ELSE NEW.actualizado_por END);
  v_campos text[] := ARRAY['descuento_1', 'vip', 'clinica', 'mayoreo', 'premium', 'excepcion_estado', 'motivo'];
  v_antes jsonb; v_despues jsonb;
  v_producto bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT jsonb_object_agg(k, v) INTO v_antes FROM jsonb_each(to_jsonb(OLD)) e(k, v) WHERE k = ANY (v_campos);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT jsonb_object_agg(k, v) INTO v_despues FROM jsonb_each(to_jsonb(NEW)) e(k, v) WHERE k = ANY (v_campos);
  END IF;
  IF TG_OP = 'UPDATE' AND v_antes IS NOT DISTINCT FROM v_despues THEN RETURN NEW; END IF;
  v_producto := CASE WHEN TG_OP = 'DELETE' THEN OLD.product_id ELSE NEW.product_id END;
  INSERT INTO public.precio_reglas_historial (objeto, objeto_id, laboratorio_id, product_id, accion, antes, despues, motivo, por)
  VALUES ('regla', coalesce(NEW.id, OLD.id),
          coalesce(NEW.laboratorio_id, OLD.laboratorio_id,
                   (SELECT p.laboratorio_id FROM public.products p WHERE p.id = v_producto)),
          coalesce(NEW.product_id, OLD.product_id),
          CASE TG_OP WHEN 'INSERT' THEN 'crear' WHEN 'DELETE' THEN 'quitar'
               ELSE CASE WHEN NEW.excepcion_estado IS DISTINCT FROM OLD.excepcion_estado
                         THEN 'excepcion_' || coalesce(NEW.excepcion_estado, 'quitada') ELSE 'cambiar' END END,
          v_antes, v_despues, CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.motivo END, v_por);
  RETURN coalesce(NEW, OLD);
END $function$;

UPDATE public.precio_reglas_historial h SET laboratorio_id = p.laboratorio_id
  FROM public.products p
 WHERE h.laboratorio_id IS NULL AND h.product_id = p.id AND p.laboratorio_id IS NOT NULL;
