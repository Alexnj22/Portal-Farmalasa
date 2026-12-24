SET lock_timeout = '5s';

-- Una cantidad imposible no se guarda (2026-12-23): escanear dos veces podía
-- dejar el código de barras como cantidad. Va después del 3 (el orden con el 9 y
-- el 10 da igual). Tope por anotación: 999, o el doble de lo que dice el sistema
-- si es más. Medido hoy: la existencia más alta de un renglón es 801 (recargas) y
-- de un medicamento 509; lo más que se ha contado es 440. Más de 999 se anota en
-- partes: las anotaciones se suman. `guardar_conteo_item` guarda el total del
-- renglón (`p_es_total`): ahí no hay partes, y si la cantidad no cambia no se frena.
-- El aviso no dice el número del sistema: quien cuenta, cuenta a ciegas.
CREATE FUNCTION public.conteo_cantidad_posible(p_cantidad integer, p_sistema integer, p_es_total boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public, extensions AS $$
BEGIN
  IF p_cantidad > greatest(999, 2::bigint * coalesce(p_sistema, 0)) THEN
    RAISE EXCEPTION 'CANTIDAD_IMPOSIBLE: Esa cantidad es demasiado grande. Revisa que no sea un código escaneado. Si de verdad hay más de 999, %.',
      CASE WHEN p_es_total THEN 'cuéntalo por zonas' ELSE 'anótalo en partes' END;
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.conteo_cantidad_posible(integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_cantidad_posible(integer, integer, boolean) TO service_role;

DO $m$
DECLARE c record; v text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('public.conteo_anotar(uuid,uuid,integer,timestamptz,uuid,integer,text,text,date,boolean,bigint,bigint,numeric,integer,timestamptz,jsonb)', $a$  v_antes := v_i.fisico_cantidad;
$a$, $n$  PERFORM conteo_cantidad_posible(p_cantidad, v_i.sistema_cantidad);
  v_antes := v_i.fisico_cantidad;
$n$),
    ('public.conteo_recontar(uuid,jsonb,text,timestamptz,timestamptz)', $a$  v_primero := NOT EXISTS (SELECT 1 FROM conteo_inventario_items o WHERE$a$, $n$  PERFORM conteo_cantidad_posible(max((x->>'cantidad')::int), v_i.sistema_cantidad) FROM jsonb_array_elements(p_partes) x;
  v_primero := NOT EXISTS (SELECT 1 FROM conteo_inventario_items o WHERE$n$),
    ('public.guardar_conteo_item(uuid,integer,text,text)', $a$  IF v_conteo.fuente_sistema = 'HOJA' THEN
$a$, $n$  IF v_item.fisico_cantidad IS DISTINCT FROM p_fisico_cantidad THEN PERFORM public.conteo_cantidad_posible(p_fisico_cantidad, v_item.sistema_cantidad, true); END IF;

  IF v_conteo.fuente_sistema = 'HOJA' THEN
$n$),
    ('public.inventario_inicial_anotar(bigint,uuid,text,integer,text,text,integer,text,date,integer,numeric,jsonb)', $a$  IF p_vineta < 0 THEN$a$, $n$  PERFORM conteo_cantidad_posible(p_cantidad, NULL);
  IF p_vineta < 0 THEN$n$)
  ) t(fn, a, n) LOOP
    v := pg_get_functiondef(c.fn::regprocedure);
    CONTINUE WHEN position('conteo_cantidad_posible' IN v) > 0;
    IF (length(v) - length(replace(v, c.a, ''))) <> length(c.a) THEN RAISE EXCEPTION '% cambió', c.fn; END IF;
    EXECUTE replace(v, c.a, c.n);
  END LOOP;
END $m$;
NOTIFY pgrst, 'reload schema';
