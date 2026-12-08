SET lock_timeout = '5s';
-- Crons: sólo base, ninguna petición al sistema de origen.
-- lotes-al-dia sigue a la copia del inventario (corre 12-23,0-5 UTC).
-- lotes-cierre-del-dia cierra el día de El Salvador que acaba de terminar (00:20 SV).
SELECT cron.schedule('lotes-al-dia', '*/5 12-23,0-5 * * *', $c$SELECT public.lotes_al_dia()$c$);
SELECT cron.schedule('lotes-cierre-del-dia', '20 6 * * *', $c$SELECT public.lotes_cierre_del_dia()$c$);
