-- El aviso de contingencia de la farmacia (evento v4). Un aviso por
-- establecimiento y tipo de contingencia (CAT-005), con hasta 1000 documentos;
-- con el aviso RECIBIDO, cada documento se transmite. Probada en el entorno de
-- pruebas el 2026-12-07.
SET lock_timeout = '5s';

CREATE TABLE public.emision_contingencias (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    establecimiento_id bigint NOT NULL REFERENCES public.emision_establecimientos(id),
    ambiente           text NOT NULL CHECK (ambiente IN ('00','01')),
    codigo_generacion  uuid NOT NULL UNIQUE,
    tipo               smallint NOT NULL CHECK (tipo BETWEEN 1 AND 5),
    desde              timestamptz NOT NULL,
    hasta              timestamptz NOT NULL,
    json               jsonb NOT NULL,
    firmado            text NOT NULL,
    estado             text NOT NULL CHECK (estado IN ('recibido','rechazado')),
    sello              text,
    respuesta          jsonb,
    creado_por         uuid REFERENCES public.employees(id),
    created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX emision_contingencias_establecimiento ON public.emision_contingencias (establecimiento_id);

ALTER TABLE public.emision_contingencias ENABLE ROW LEVEL SECURITY;
CREATE POLICY emision_contingencias_select ON public.emision_contingencias FOR SELECT TO authenticated
    USING ((SELECT public.auth_has_module_permission('facturacion', 'can_view')));
REVOKE ALL ON public.emision_contingencias FROM anon, authenticated;
GRANT SELECT ON public.emision_contingencias TO authenticated;
GRANT ALL ON public.emision_contingencias TO service_role;

ALTER TABLE public.emision_documentos
    ADD COLUMN contingencia_id bigint REFERENCES public.emision_contingencias(id);
CREATE INDEX emision_documentos_contingencia ON public.emision_documentos (contingencia_id) WHERE contingencia_id IS NOT NULL;
