SET lock_timeout = '5s';
-- Ola de la venta (9 y 12): los avisos de recetas y de errores de producto
-- llevan a la pantalla «Recetas y reportes» (/recetas-y-reportes, pestaña en
-- la dirección), la misma en la web y en la app. El enlace se guarda en cada
-- aviso al crearlo; hoy ninguna pantalla llama a estas funciones, así que
-- ningún aviso queda apuntando a una ruta que todavía no existe.
DO $$
DECLARE
  f record; v_def text; v_nuevo text;
BEGIN
  FOR f IN SELECT * FROM (VALUES
      ('solicitar_receta', $q$'RECETA_SOLICITADA', 'Solicitud de receta',$q$, $q$NULL, jsonb_build_object('solicitud_id', v_id$q$, $q$'/recetas-y-reportes?tab=recetas', jsonb_build_object('solicitud_id', v_id$q$),
      ('responder_solicitud_receta', $q$'RECETA_SOLICITADA_RESPUESTA'$q$, $q$NULL, jsonb_build_object('solicitud_id', p_id$q$, $q$'/recetas-y-reportes?tab=recetas', jsonb_build_object('solicitud_id', p_id$q$),
      ('reportar_error_producto', $q$'PRODUCTO_ERROR_REPORTADO'$q$, $q$NULL, jsonb_build_object('reporte_id', v_id$q$, $q$'/recetas-y-reportes?tab=errores', jsonb_build_object('reporte_id', v_id$q$),
      ('responder_error_producto', $q$'PRODUCTO_ERROR_RESPUESTA'$q$, $q$NULL, jsonb_build_object('reporte_id', p_id$q$, $q$'/recetas-y-reportes?tab=errores', jsonb_build_object('reporte_id', p_id$q$)
    ) v(fn, marca, viejo, nuevo) LOOP
    SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p
     WHERE p.proname = f.fn AND p.pronamespace = 'public'::regnamespace;
    IF v_def IS NULL OR position(f.marca IN v_def) = 0 OR (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION '%: no tiene el aviso esperado, no se toca', f.fn;
    END IF;
    EXECUTE replace(v_def, f.viejo, f.nuevo);
  END LOOP;
END $$;
