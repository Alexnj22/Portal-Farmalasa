SET lock_timeout = '5s';
-- Ola de la venta (11), pedido del usuario (2026-12-12): el banner de la venta
-- como el de la app de clientes, con la foto de la oferta y que pase solo.
-- preventa_promociones gana `titulo` e `imagen_path` (la oferta publicada y
-- vigente que apunta a la promoción, o su banner). La foto vive en el bucket
-- PRIVADO `ofertas-clientes`, que hoy sólo lee quien tiene el módulo de
-- ofertas: una policy nueva deja leer a quien vende (preventa) SÓLO las fotos
-- de ofertas y banners publicados y vigentes, que la app ya muestra al
-- público. Las policies que había no se tocan.

-- La policy busca por `name` una vez por objeto: por índice.
CREATE INDEX IF NOT EXISTS ofertas_clientes_imagen_idx ON public.ofertas_clientes (imagen_path) WHERE publicada;
CREATE INDEX IF NOT EXISTS app_banners_imagen_idx ON public.app_banners (imagen_path) WHERE publicada;

-- ¿Quien llama vende en alguna sucursal? (preventa, ver o editar)
CREATE OR REPLACE FUNCTION public.preventa_puede_ver_ofertas()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT EXISTS (
    SELECT 1 FROM public.employees e
      JOIN public.role_permissions rp ON rp.role_id IN (e.role_id, e.secondary_role_id)
     WHERE e.id = public.auth_employee_id() AND e.status = 'ACTIVO'
       AND rp.module_key = 'preventa' AND (rp.can_view OR rp.can_edit));
$f$;
REVOKE EXECUTE ON FUNCTION public.preventa_puede_ver_ofertas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_puede_ver_ofertas() TO authenticated, service_role;

-- ¿Es la foto de una oferta o un banner publicados y vigentes hoy?
CREATE OR REPLACE FUNCTION public.oferta_imagen_publicada(p_name text)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT EXISTS (SELECT 1 FROM public.ofertas_clientes o
                  WHERE o.publicada AND o.imagen_path = p_name
                    AND (now() AT TIME ZONE 'America/El_Salvador')::date
                        BETWEEN coalesce(o.inicio, '-infinity') AND coalesce(o.fin, 'infinity'))
      OR EXISTS (SELECT 1 FROM public.app_banners b
                  WHERE b.publicada AND b.imagen_path = p_name
                    AND (now() AT TIME ZONE 'America/El_Salvador')::date
                        BETWEEN coalesce(b.inicio, '-infinity') AND coalesce(b.fin, 'infinity'));
$f$;
REVOKE EXECUTE ON FUNCTION public.oferta_imagen_publicada(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.oferta_imagen_publicada(text) TO authenticated, service_role;

DROP POLICY IF EXISTS ofertas_clientes_obj_select_publicada ON storage.objects;
CREATE POLICY ofertas_clientes_obj_select_publicada ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'ofertas-clientes'
         AND (SELECT public.preventa_puede_ver_ofertas())
         AND public.oferta_imagen_publicada(name));

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_promociones(bigint,integer[])'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$           e.fin, coalesce(x.existencia, 0) AS existencia, coalesce(v.vendido, 0) AS vendido
$q$,
     $q$           e.fin, coalesce(x.existencia, 0) AS existencia, coalesce(v.vendido, 0) AS vendido,
           coalesce(ofe.titulo, e.texto_corto) AS titulo, ofe.imagen_path
$q$),
    ($q$      LEFT JOIN vendido v ON v.id = e.id
$q$,
     $q$      LEFT JOIN vendido v ON v.id = e.id
      -- La oferta publicada y vigente de esa promoción para esta sucursal, y su foto
      -- (o la de su banner).
      LEFT JOIN LATERAL (
        SELECT o.titulo,
               coalesce(o.imagen_path,
                        (SELECT b.imagen_path FROM public.app_banners b
                          WHERE b.oferta_id = o.id AND b.publicada AND b.imagen_path IS NOT NULL
                            AND v_hoy BETWEEN coalesce(b.inicio, v_hoy) AND coalesce(b.fin, v_hoy)
                          ORDER BY b.orden NULLS LAST, b.updated_at DESC LIMIT 1)) AS imagen_path
          FROM public.ofertas_clientes o
         WHERE o.promocion_id = e.promocion_id AND o.publicada
           AND v_hoy BETWEEN coalesce(o.inicio, v_hoy) AND coalesce(o.fin, v_hoy)
           AND (coalesce(cardinality(o.branch_ids), 0) = 0 OR p_branch = ANY (o.branch_ids))
         ORDER BY o.orden NULLS LAST, o.updated_at DESC LIMIT 1) ofe ON true
$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_promociones no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
