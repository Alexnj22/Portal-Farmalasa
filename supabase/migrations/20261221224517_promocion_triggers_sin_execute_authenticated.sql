-- Las dos funciones de trigger de 20261221224242 sólo las llama el trigger:
-- nadie con sesión las ejecuta a mano (el REVOKE de allá olvidó a authenticated).
SET lock_timeout = '5s';
REVOKE EXECUTE ON FUNCTION public.promocion_renglon_al_quitar_restaura() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.promocion_renglon_al_reabrir_fija() FROM PUBLIC, anon, authenticated;
