-- Precios desde el portal (fase 1 de sistema único, 2026-12-07).
-- Decisiones del usuario: las listas van por LABORATORIO o por PRODUCTO (el
-- producto gana), ningún precio deja pérdida, y el cambio es directo para el
-- jefe de compras y logística y los cuatro cargos de administración.
-- La regla vive en supabase/functions/_shared/precios.ts; aquí sólo se guarda.
-- Las escrituras las hace la función `precios-catalogo` (service role): sin
-- policies de escritura a propósito.
--
-- Mientras el ERP siga conectado (decisión del usuario, 2026-12-07: «se empiece
-- usando el portal y migre del portal al erp, así como clientes»), cada cambio
-- entra a `precio_cambios` como cola y se escribe en el ERP: en el momento y,
-- si falla, por el cron `empujar-precios-erp`. El espejo (`product_precios`) se
-- actualiza recién cuando el ERP lo aceptó, así el sync de cada 10 min nunca
-- revierte un precio del portal. Cuando el usuario diga «pasamos a la 3.0» se
-- apaga `sistema_unico.erp_conectado` del circuito 'catalogo': el portal
-- escribe directo y el cron deja de llamar.
SET lock_timeout = '5s';

CREATE TABLE public.precio_reglas (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  laboratorio_id  integer REFERENCES public.laboratorios(id) ON DELETE CASCADE,
  product_id      integer REFERENCES public.products(id) ON DELETE CASCADE,
  -- Porcentaje DEBAJO del Regular; NULL = esa lista no tiene regla aquí.
  descuento_1     numeric(5,2) CHECK (descuento_1 >= 0 AND descuento_1 < 100),
  vip             numeric(5,2) CHECK (vip >= 0 AND vip < 100),
  clinica         numeric(5,2) CHECK (clinica >= 0 AND clinica < 100),
  mayoreo         numeric(5,2) CHECK (mayoreo >= 0 AND mayoreo < 100),
  premium         numeric(5,2) CHECK (premium >= 0 AND premium < 100),
  actualizado_por uuid REFERENCES public.employees(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT precio_reglas_de_uno CHECK ((laboratorio_id IS NULL) <> (product_id IS NULL))
);
CREATE UNIQUE INDEX precio_reglas_laboratorio_uq ON public.precio_reglas (laboratorio_id) WHERE laboratorio_id IS NOT NULL;
CREATE UNIQUE INDEX precio_reglas_producto_uq ON public.precio_reglas (product_id) WHERE product_id IS NOT NULL;
ALTER TABLE public.precio_reglas ENABLE ROW LEVEL SECURITY;
CREATE POLICY precio_reglas_select ON public.precio_reglas FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos', 'can_view')));

-- Quién cambió qué precio y por qué. Historial de negocio: no se purga.
CREATE TABLE public.precio_cambios (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id       integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  id_presentacion  integer NOT NULL,
  lista            text NOT NULL CHECK (lista IN ('vineta','descuento_1','vip','clinica','mayoreo','premium','precio_7')),
  antes            numeric(12,4),
  despues          numeric(12,4) NOT NULL,
  -- 'manual' | 'regla_producto' | 'regla_laboratorio' | 'masivo'
  origen           text NOT NULL CHECK (origen IN ('manual','regla_producto','regla_laboratorio','masivo')),
  lote             uuid,           -- los cambios de una misma operación
  empleado_id      uuid NOT NULL REFERENCES public.employees(id),
  -- La cola hacia el ERP. `erp_aplica = false`: nació con el ERP ya cortado.
  erp_aplica       boolean NOT NULL DEFAULT true,
  erp_enviado_at   timestamptz,
  erp_intentos     smallint NOT NULL DEFAULT 0,
  erp_error        text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX precio_cambios_cola_idx ON public.precio_cambios (product_id, id_presentacion)
  WHERE erp_aplica AND erp_enviado_at IS NULL;
CREATE INDEX precio_cambios_empleado_idx ON public.precio_cambios (empleado_id);
CREATE INDEX precio_cambios_producto_idx ON public.precio_cambios (product_id, created_at DESC);
CREATE INDEX precio_cambios_lote_idx ON public.precio_cambios (lote) WHERE lote IS NOT NULL;
ALTER TABLE public.precio_cambios ENABLE ROW LEVEL SECURITY;
CREATE POLICY precio_cambios_select ON public.precio_cambios FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos', 'can_view')));

-- La capacidad: cambiar precios y reglas.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit)
SELECT r.id, 'productos_editar_precios', true, true
FROM public.roles r
WHERE r.id IN (2, 3, 11, 12, 13, 33)
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.module_key = 'productos_editar_precios');

-- El interruptor de la 3.0: un circuito por fila. Mientras `erp_conectado`,
-- el portal escribe también en el ERP; al cortarlo, sólo en el portal.
CREATE TABLE public.sistema_unico (
  circuito       text PRIMARY KEY,
  erp_conectado  boolean NOT NULL DEFAULT true,
  cortado_at     timestamptz,
  nota           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sistema_unico ENABLE ROW LEVEL SECURITY;
CREATE POLICY sistema_unico_select ON public.sistema_unico FOR SELECT TO authenticated USING (true);
INSERT INTO public.sistema_unico (circuito, nota)
VALUES ('catalogo', 'Productos y precios: el portal decide y el cambio se escribe también en el ERP hasta la 3.0.')
ON CONFLICT DO NOTHING;

-- Sin fila = conectado: cortar exige decirlo.
CREATE FUNCTION public.erp_conectado(p_circuito text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT coalesce((SELECT erp_conectado FROM public.sistema_unico WHERE circuito = p_circuito), true);
$$;
REVOKE EXECUTE ON FUNCTION public.erp_conectado(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_conectado(text) TO authenticated, service_role;

-- La red: lo que no salió en el momento. Sólo llama si hay cola (cero
-- peticiones al ERP con la cola vacía) y nunca con el ERP cortado. Diez
-- intentos y se deja de insistir: queda a la vista en la pantalla.
SELECT cron.schedule('empujar-precios-erp', '5,15,25,35,45,55 * * * *', $cron$
  SELECT net.http_post(
    url     := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/precios-catalogo',
    headers := jsonb_build_object('Content-Type','application/json',
                 'Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='sync_invoke_secret')),
    body    := '{"accion":"drenar"}'::jsonb,
    timeout_milliseconds := 150000)
  WHERE public.erp_conectado('catalogo')
    AND EXISTS (SELECT 1 FROM public.precio_cambios
                 WHERE erp_aplica AND erp_enviado_at IS NULL AND erp_intentos < 10);
$cron$);
