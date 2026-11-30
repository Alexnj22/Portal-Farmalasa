/**
 * El control de los cupones de regalo (2026-11-30, pedido del usuario: «llevemos
 * el control de cuántos se han canjeado»). Un código para todos que el cliente
 * escribe en su app; aquí, por promoción, cuántos lo canjearon y qué pasó con
 * esos puntos. Sólo se muestra si existe alguna promoción con código.
 *
 * La regla del canje vive en la base (`puntos_canjear_codigo`) y el conteo
 * también (`puntos_promocion_canjes`): esta pantalla no suma nada.
 */
import React, { useEffect, useState } from 'react';
import { Ticket, Coins, ShoppingBag, CalendarX, Wallet, Gift } from 'lucide-react';
import StatCard from '../../components/common/StatCard';
import CarrilCards from '../../components/common/CarrilCards';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { fetchCanjesDePromociones } from '@nucleo/data/puntos';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import { rango12 } from '@nucleo/utils/hora';

const pts = (n) => formatQty(Number(n) || 0);

export default function CuponesDeRegalo({ version = 0 }) {
    const [lista, setLista] = useState(null);

    useEffect(() => {
        let vivo = true;
        fetchCanjesDePromociones()
            .then((r) => { if (vivo) setLista(r.filter((p) => p.codigo)); })
            .catch((e) => { console.error('puntos_promocion_canjes:', e?.message ?? e); if (vivo) setLista([]); });
        return () => { vivo = false; };
    }, [version]);

    if (!lista?.length) return null;

    return (
        <section className="space-y-3">
            {lista.map((p) => (
                <div key={p.clave} className="space-y-3">
                    <div className="space-y-0.5">
                        <TituloDeSeccion>{`${p.nombre} · ${p.codigo}`}</TituloDeSeccion>
                        <p className="text-caption text-content-2">
                            {`${fechaTexto(p.inicia_at, { weekday: 'long', day: 'numeric', month: 'long' })}, ${rango12(p.inicia_at, p.termina_at)} · ${pts(p.puntos)} puntos que duran ${p.dias_vigencia} días`}
                        </p>
                    </div>
                    <CarrilCards ariaLabel={`Canjes del cupón ${p.codigo}`}>
                        <StatCard icon={Ticket} iconBg="bg-brand/10" iconCls="text-brand-text"
                            label="Canjeados" value={pts(p.canjeados)} sub={p.premios?.length ? `${pts(p.con_puntos)} con puntos` : 'Personas'} />
                        <StatCard icon={Coins} iconBg="bg-success/10" iconCls="text-success-text"
                            label="Puntos dados" value={pts(p.puntos_dados)} sub={`Valen ${formatMoney((Number(p.puntos_dados) || 0) / 100)}`} />
                        <StatCard icon={ShoppingBag} iconBg="bg-brand/10" iconCls="text-brand-text"
                            label="Usados" value={pts(p.puntos_usados)} sub="En compras" />
                        <StatCard icon={Wallet} iconBg="bg-warning/10" iconCls="text-warning-text"
                            label="Por usar" value={pts(p.puntos_vigentes)} sub="Todavía en las cuentas" />
                        <StatCard icon={CalendarX} iconBg="bg-danger/10" iconCls="text-danger-text"
                            label="Vencidos" value={pts(p.puntos_vencidos)} sub="No se usaron a tiempo" />
                    </CarrilCards>
                    {/* Los premios del sorteo (2026-11-30): cuántos salieron de su
                        cupo y cuántos ya se retiraron en una sucursal. */}
                    {p.premios?.length ? (
                        <CarrilCards ariaLabel={`Premios del cupón ${p.codigo}`}>
                            {p.premios.map((pr) => (
                                <StatCard key={pr.nombre} icon={Gift} iconBg="bg-brand/10" iconCls="text-brand-text"
                                    label={pr.nombre} value={`${pts(pr.salieron)} de ${pts(pr.cupo)}`}
                                    sub={`${pts(pr.entregados)} retirados`} />
                            ))}
                        </CarrilCards>
                    ) : null}
                </div>
            ))}
        </section>
    );
}
