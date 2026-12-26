import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchCorteParaElPapel, fetchCortesDelDiaDeSala, resolverCorte, salaConCajaAbierta, salaYaCerro } from '@nucleo/data/cortes';
import CerrarElDiaAhora from './CerrarElDiaAhora';
import EntregaDeCaja from './EntregaDeCaja';
import { cerrarElDia, fetchBolsaDeCorte } from '@nucleo/data/bolsas';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { hora12 } from '@nucleo/utils/hora';
import { hoySV } from '@nucleo/utils/fecha';

// El día de caja en hora de El Salvador. Se usa para no ofrecer el cierre del
// día al confirmar un corte VIEJO: `sala_ya_cerro` mira el reloj de ahora, así
// que firmar el de anteayer a las 21:00 contestaría que sí — y lo que se
// cerraría es el día de HOY, que no tiene nada que ver.

/**
 * Confirmar o descartar un corte — la ÚNICA escritura, para las cuatro
 * pantallas que la ofrecen: el módulo, la baldosa del Inicio, el detalle y la
 * campana.
 *
 * Existe por la misma razón que `useDecidirSolicitud`: el módulo y la baldosa
 * ya tenían **la misma función copiada** —`confirmarRapido`, idéntica salvo el
 * `origen` y a quién avisarle que recargue— y el detalle una tercera versión
 * con motivo y observación. Agregarle el cuarto camino desde la campana sin
 * juntarlas primero era garantizar que alguna se quedara atrás: el día que
 * cambie qué se escribe en la bitácora, o qué dice el aviso de error, hay que
 * poder cambiarlo en un solo sitio.
 *
 * Lo que NO decide es CUÁNDO se confirma de un clic y cuándo hay que abrir el
 * detalle — eso vive en `TarjetaCorte` (`seConfirmaDeUnClic`), que es la regla
 * de pantalla. Acá sólo se escribe.
 *
 * Devuelve `true` si quedó guardado, para que el llamador decida qué hacer
 * después (recargar su lista, cerrar su diálogo, apagar su aviso).
 *
 * ── La ENTREGA DE LA CAJA se pide desde acá, no en las cuatro pantallas ────
 * Un corte CONFIRMADO es una bolsa de efectivo, así que ese clic es el momento
 * en que el dinero cambia de manos. Antes de escribir se pregunta quién la
 * recibe, y quien recibe firma con su carné. Descartar no genera bolsa y no
 * pregunta nada. (Confirmar NO cierra el turno del sistema de la caja: ver
 * `EntregaDeCaja`.)
 *
 * Va en el hook por el mismo motivo que la escritura y que la precarga del
 * motor de impresión: las CUATRO pantallas confirman de verdad —medido sobre 7
 * días: módulo 12, campana 8, mi caja 3, Inicio 3—, así que ponerlo en una sola
 * dejaría fuera el 75% de las confirmaciones, y una quinta pantalla nueva se
 * olvidaría de pedirlo.
 *
 * Por eso `resolver` **no devuelve hasta que la entrega se resolvió**: quien
 * llama sigue haciendo su trabajo de después (imprimir el papel, cerrar el
 * turno) exactamente igual que antes, sin saber que hubo un diálogo en el
 * medio. Un `false` temprano habría cortado esa cadena en silencio.
 *
 * Quien lo usa tiene que pintar `dialogoDeEntrega` en su árbol. Sin eso el
 * diálogo no aparece y la confirmación se queda esperando para siempre.
 */
export default function useResolverCorte({ nombreSala = {}, origen = 'modulo' } = {}) {
    const navigate = useNavigate();
    const { user, hasPermission, getScope } = useAuth();
    const showToast = useToastStore((s) => s.showToast);
    const [ocupadoId, setOcupadoId] = useState(null);

    // ── El motor de impresión se baja ANTES de escribir ─────────────────────
    //
    // Los dos módulos que arman la etiqueta viajan en su propio chunk, y eso los
    // ata al despliegue que tenía la pestaña cuando se abrió. Tras publicar una
    // versión, el archivo con el hash viejo ya no existe: el `import()` devuelve
    // el `index.html` del portal, tira, y el bloque de impresión de abajo muere
    // en su `catch` — el corte queda confirmado, la bolsa creada y la etiqueta
    // nunca sale.
    //
    // No es hipotético. Los TRES cortes que se confirmaron sin etiqueta cayeron
    // dentro de los tres minutos siguientes a un despliegue: S3-1126 (24-ago
    // 21:17, despliegues 21:15 y 21:20), S5-1113 (24-ago 12:26, despliegues
    // 12:24 y 12:29) y S2-1065 (20-ago 12:00, despliegue 11:57). En los tres la
    // etiqueta la terminó mandando otra persona minutos después, a mano.
    //
    // Bajarlo al montar no evita el chunk muerto —eso no se puede desde acá—:
    // lo adelanta a un momento en que recargar no cuesta nada, y deja el módulo
    // en memoria para cuando se apriete confirmar. Va ACÁ y no en las cuatro
    // pantallas que confirman por la misma razón que la escritura: una quinta
    // pantalla nueva se olvidaría de pedirlo, y el modo de falla es mudo.
    useEffect(() => {
        import('@nucleo/utils/ticketPrint').catch(() => {});
        import('@nucleo/utils/bolsaComprobante').catch(() => {});
        import('@nucleo/utils/corteTicket').catch(() => {});
    }, []);

    const escribir = useCallback(async (corte, estado, {
        motivo = null, observaciones = null,
        recibidoPor = null, vale = null, sinEntregaMotivo = null,
    } = {}) => {
        if (!corte || ocupadoId) return false;
        setOcupadoId(corte.id);
        const sala = nombreSala[corte.branch_id] || '';
        // La entrada de la bitácora la anota `resolverCorte` (D3, 2026-09-28).
        const { error } = await resolverCorte(corte.id, estado, {
            motivo, observaciones, recibidoPor, vale, sinEntregaMotivo,
        }, { sucursal: sala, fecha: corte.fecha, hora: corte.hora, diferencia: corte.tramo, origen });
        setOcupadoId(null);
        if (error) {
            showToast?.('No se pudo guardar', mensajeAmigable(error, 'Vuelve a intentar en un momento.'), 'error');
            return false;
        }
        showToast?.(
            estado === 'CONFIRMADO' ? 'Corte confirmado' : 'Corte descartado',
            `${sala} · ${hora12(corte.hora)}`.trim(), 'success',
        );

        // ── LOS DOS PAPELES DEL ACTO SALEN ACÁ, no en la pantalla ──────────
        //
        // Confirmar un corte produce dos documentos —el comprobante del corte y
        // la etiqueta de la bolsa— y los dos tienen que salir desde las cuatro
        // pantallas que confirman. Que uno viviera acá y el otro en Mi caja es
        // exactamente cómo La Popular terminó con la etiqueta en la mano y sin
        // comprobante (4-sep, corte 14467).
        //
        // Al confirmar, un disparador crea la bolsa con el efectivo del tramo.
        // Antes nadie mandaba su etiqueta al rollo: había que ir a la pestaña de
        // bolsas y apretar imprimir, y la bolsa que se quedaba sin etiqueta
        // llegaba a administración sin nada que la identificara.
        //
        // Los dos parámetros de `imprimirDocumento` dicen lo mismo desde dos
        // lados, y valen para los dos papeles: salen SOLOS y tienen que salir
        // DONDE ESTÁ LA SALA. Con `sala`, lo que no se pueda imprimir en esta
        // computadora se deja en la cola de esa sucursal y lo saca el agente de
        // su caja — que es lo único que funciona cuando quien confirma lo hace
        // desde el teléfono. Y `soloDirecta` evita el último recurso: un diálogo
        // de impresión que nadie pidió, en una máquina que no es la caja.
        if (estado === 'CONFIRMADO') {
            /* ── El comprobante del corte, en las CUATRO pantallas ──────────
             *
             * Regla del usuario (4-sep): «corte confirmado significa papel de
             * corte también, así que debe imprimir ambos en ambos casos».
             *
             * Vivía en `MiCajaView`, armado con la respuesta de
             * `hacer-corte-caja` que quedaba en memoria de esa pestaña. O sea
             * que sólo salía si el corte se hacía y se confirmaba en la misma
             * sesión de esa pantalla — y la etiqueta de la bolsa, que se manda
             * desde acá, salía siempre. Los dos papeles del mismo acto, con dos
             * alcances distintos.
             *
             * Medido en La Popular el 4-sep (corte 14467): se confirmó desde el
             * módulo, la etiqueta salió, el comprobante no, y lo apretaron TRES
             * veces buscándolo — `bolsas.etiqueta_version` quedó en 3. Sobre 7
             * días, el módulo confirma 12 veces contra 3 de Mi caja: el camino
             * que tenía papel era el minoritario.
             *
             * El papel se arma desde la FILA (`resultadoDeLaFila`) y no desde la
             * respuesta del corte, porque acá la respuesta no existe: quien
             * confirma desde el módulo no cortó. La fila la trae
             * `fetchCorteParaElPapel`, que pide las columnas que la lista no
             * lleva —el texto del tiquete y las líneas de la cuenta—: una vez,
             * al confirmar, y no en cada refresco del Inicio.
             *
             * `sala` y `soloDirecta` por lo mismo que la etiqueta: el papel se
             * anexa al corte, que está EN la sala. Quien confirma desde el
             * teléfono o desde la oficina no tiene por qué ver un diálogo de
             * impresión de una computadora que no es la caja. */
            try {
                /* Los cortes del día van para la base del TRAMO: el papel dice
                 * la diferencia de este corte, no la acumulada del día, igual
                 * que la tarjeta. Si no se pudieron leer, `previo` queda en
                 * `null` y el papel cae a la acumulada — que es la que imprime
                 * el sistema de la caja, no un número inventado. */
                const [{ corte: fila }, delDia, { imprimirDocumento },
                       { construirComprobanteDeCorte },
                       { resultadoDeLaFila, acumuladoAntesDe, conTramoDelCorte }] =
                    await Promise.all([
                        fetchCorteParaElPapel(corte.id),
                        fetchCortesDelDiaDeSala({ branchId: corte.branch_id, fecha: corte.fecha }),
                        import('@nucleo/utils/ticketPrint'),
                        import('@nucleo/utils/corteTicket'),
                        import('@nucleo/utils/cortesDiagnostico'),
                    ]);
                if (!fila) {
                    showToast?.('El comprobante no salió',
                        'No se pudo leer el corte para armar el papel. '
                        + 'Imprímelo desde Mi caja.', 'error', 9000);
                } else {
                    const r = await imprimirDocumento(construirComprobanteDeCorte({
                        resultado: conTramoDelCorte(resultadoDeLaFila(fila),
                            delDia.error ? null
                                : acumuladoAntesDe(delDia.cortes, { hora: fila.hora, excluirId: fila.id })),
                        sala,
                        // Quien FIRMA el corte, que es lo que este papel prueba.
                        // No es necesariamente quien lo hizo — eso lo dice la
                        // fila, y la pantalla ya lo muestra.
                        hechoPor: user?.name || '',
                        hechoAt: new Date().toISOString(),
                    }), { soloDirecta: true, sala: corte.branch_id });
                    if (!r.ok) {
                        console.error('cortes: el comprobante no se pudo mandar:', r.detalle);
                        showToast?.('El comprobante no salió',
                            `La caja no lo recibió. ${r.detalle || ''}`.trim(), 'error', 9000);
                    }
                }
            } catch (err) {
                // Que no salga el papel NO deshace una confirmación guardada.
                console.error('cortes: no se pudo imprimir el comprobante:', err?.message);
                showToast?.('El comprobante no salió',
                    'No se pudo preparar el papel.', 'error', 9000);
            }

            // Que no salga el papel no puede deshacer una confirmación ya
            // guardada —el dinero es lo que importa— pero SÍ tiene que decirlo.
            // Hasta hoy los tres caminos de fallo eran mudos: la bolsa que no se
            // pudo leer, el `catch`, y un `r.ok` sin `else`. Una etiqueta que no
            // sale y no avisa es una bolsa que llega a administración sin nada
            // escrito encima, que es el problema entero que esto vino a
            // resolver. El aviso dura más que los otros a propósito: quien
            // confirma ya está mirando otra cosa.
            const avisar = (detalle, folio = '') => showToast?.(
                'La etiqueta no salió',
                `${folio ? `${folio} · ` : ''}${detalle} Imprímela desde Bolsas.`,
                'error', 9000,
            );
            try {
                const { bolsa, error: errorBolsa } = await fetchBolsaDeCorte(corte.id);
                if (errorBolsa) {
                    avisar('No se pudo leer la bolsa de este corte.');
                } else if (bolsa) {
                    const [{ imprimirDocumento }, { construirEtiquetaDeBolsa },
                           { marcarEtiquetaImpresa, fetchChequesDeBolsa }] =
                        await Promise.all([
                            import('@nucleo/utils/ticketPrint'),
                            import('@nucleo/utils/bolsaComprobante'),
                            import('@nucleo/data/bolsas'),
                        ]);
                    const cheques = await fetchChequesDeBolsa(bolsa.id);
                    if (!cheques) { avisar('No se pudo leer si lleva cheques.', bolsa.folio); return true; }
                    const r = await imprimirDocumento(construirEtiquetaDeBolsa({
                        bolsa,
                        sala,
                        salidas: [],
                        // Las salidas van en `[]` porque la bolsa acaba de nacer
                        // y todavía no tuvo ninguna. Los cheques NO se pueden
                        // dar por vacíos con el mismo argumento: el cheque ya
                        // estaba cobrado cuando el corte se confirmó, así que
                        // ésta es justamente la primera etiqueta que tiene que
                        // nombrarlo. Se pregunta.
                        cheques,
                        cerradaPor: user?.name || '',
                        // El número que va impreso se calcula acá y la constancia
                        // se escribe DESPUÉS de mandarlo, no antes. Al revés
                        // —como estaba— un envío que fallaba dejaba la bolsa con
                        // `etiqueta_impresa_at` puesto: el papel no existía y la
                        // pantalla ya no mostraba «Sin etiqueta», que es la única
                        // señal que sobrevive al toast. Marcar primero borraba
                        // justo la evidencia del fallo.
                        version: (bolsa.etiqueta_version || 0) + 1,
                        impresaAt: new Date().toISOString(),
                    }), { soloDirecta: true, sala: corte.branch_id });
                    if (r.ok) {
                        await marcarEtiquetaImpresa(bolsa.id);
                        showToast?.('Etiqueta enviada', `${bolsa.folio} · pégala en la bolsa`, 'success');
                    } else {
                        console.error('cortes: la etiqueta no se pudo mandar:', r.detalle);
                        avisar('La caja no la recibió.', bolsa.folio);
                    }
                }
            } catch (err) {
                console.error('cortes: no se pudo imprimir la etiqueta de la bolsa:', err?.message);
                avisar('No se pudo preparar el papel.');
            }
        }
        return true;
    }, [ocupadoId, showToast, user, nombreSala, origen]);

    /* ── El diálogo de la entrega ──────────────────────────────────────────
     *
     * `esperando` guarda el `resolve` de la promesa que `resolver` devolvió:
     * quien confirmó sigue detenido en su `await` hasta que la entrega se
     * firma, se saltea o se cierra el diálogo. Sin eso, el llamador seguiría
     * de largo e imprimiría el papel de un corte que todavía no se escribió.
     */
    const esperando = useRef(null);
    const [pidiendo, setPidiendo] = useState(null);

    const terminar = useCallback((ok) => {
        setPidiendo(null);
        esperando.current?.(ok);
        esperando.current = null;
    }, []);

    /* ── Y DESPUÉS DEL ÚLTIMO CORTE, EL CIERRE DEL DÍA ─────────────────────
     *
     * Pedido del usuario (6-sep): «al confirmar un corte cerca de la hora de
     * cierre —con los tiempos que te dije cuando no pide entregar caja— que
     * pregunte de un solo si se hace cierre del día. Así no queda pendiente
     * hacerlo». Pasó en Salud 4 el 5-sep: corte confirmado a las 21:00, su
     * hora de cierre, y el día siguió abierto hasta las 22:37.
     *
     * La ventana es la MISMA que la de la entrega, mirada del otro lado: donde
     * `sala_ya_cerro` dice que sí, no hay a quién entregarle **porque es el
     * último corte** — o sea que lo que falta después es cerrar.
     *
     * Va en el hook y no en Mi caja por lo mismo que la entrega: sobre 7 días,
     * el módulo confirma 12 veces, la campana 8, Mi caja 3 y el Inicio 3.
     * Puesto en Mi caja, la pregunta no llegaría en el 80% de los cierres.
     *
     * `esperandoCierre` guarda el `resolve` como en la entrega: quien confirmó
     * sigue detenido en su `await` hasta que se conteste, así que su trabajo de
     * después —recargar la lista— corre con el día ya cerrado y no antes.
     */
    const esperandoCierre = useRef(null);
    const [cerrando, setCerrando] = useState(null);
    const [cerrandoOcupado, setCerrandoOcupado] = useState(false);
    const [errorDelCierre, setErrorDelCierre] = useState(null);

    const terminarCierre = useCallback(() => {
        setCerrando(null);
        setCerrandoOcupado(false);
        setErrorDelCierre(null);
        esperandoCierre.current?.();
        esperandoCierre.current = null;
    }, []);

    /* Tres condiciones antes de ofrecerlo, y ninguna sobra:
     *
     * 1. **Poder cerrar.** Cerrar el día es `caja_vales can_edit` con alcance,
     *    que NO es el permiso con el que se confirma un corte (`cortes_caja`).
     *    Gerente General y Subjefe/a de Sala confirman y no operan la caja:
     *    ofrecerles el botón sería un rechazo del servidor por respuesta.
     * 2. **Que el corte sea de HOY.** `sala_ya_cerro` mira el reloj de ahora,
     *    así que firmar a las 21:10 un corte de anteayer contestaría que sí — y
     *    lo que se cerraría es el día de hoy, que no es el de ese corte.
     * 3. **Que el día siga abierto.** Lo contesta `sala_con_caja_abierta`, que
     *    es la misma función que ya usa el portal para saberlo: sin esto, la
     *    sala que ya cerró vería la pregunta y el servidor la rechazaría.
     *    `null` es «no se pudo saber» y NO se ofrece: preguntar por algo que
     *    tal vez ya pasó es peor que no preguntar.
     */
    const ofrecerElCierre = useCallback(async (corte) => {
        if (!hasPermission?.('caja_vales', 'can_edit')) return;
        const alcance = getScope?.('caja_vales');
        const miSala = user?.branchId ?? user?.branch_id ?? null;
        if (alcance !== 'ALL' && String(miSala ?? '') !== String(corte.branch_id)) return;
        if (String(corte.fecha || '') !== hoySV()) return;
        if (await salaConCajaAbierta(corte.branch_id) !== true) return;
        await new Promise((resolve) => {
            esperandoCierre.current = resolve;
            setCerrando(corte);
        });
    }, [hasPermission, getScope, user]);

    const resolver = useCallback(async (corte, estado, opts = {}) => {
        if (!corte || ocupadoId) return false;
        // Descartar no termina el turno de nadie: un conteo que no se firmó no
        // cambió la caja de manos, así que no hay a quién entregársela.
        if (estado !== 'CONFIRMADO') return escribir(corte, estado, opts);

        /* El ÚLTIMO corte del día no pregunta nada: no hay a quién entregarle
         * («si cierra a las 7 y confirma un corte a las 7 ya es el último, no
         * debe pedir ahí nada» — usuario, 3-sep). Lo contesta el servidor con
         * la MISMA función con la que después marca el corte; calcularlo acá
         * abriría la puerta a que la pantalla no pida la firma y el servidor
         * anote que nadie recibió.
         *
         * `null` es «no se pudo saber», y ahí SÍ se pregunta: dar por cerrado
         * lo que no se pudo mirar es cómo un control se apaga solo. */
        /* Reabierto y confirmado de nuevo (2026-11-27): la entrega ya quedó
         * anotada la primera vez y `resolver_corte_caja` la conserva. Volver a
         * pedirla era preguntar algo que ya está decidido. */
        if (corte.entrega) return escribir(corte, estado, opts);

        const cerro = await salaYaCerro(corte.branch_id);
        if (cerro === true) {
            const ok = await escribir(corte, estado, opts);
            // El cierre se OFRECE después de guardar y sólo si guardó. Que la
            // pregunta se conteste o no, no cambia lo que devuelve `resolver`:
            // el corte ya quedó firmado, y decir «no se guardó» por haber
            // dicho «ahora no» sería mentirle al llamador.
            if (ok) await ofrecerElCierre(corte);
            return ok;
        }

        return new Promise((resolve) => {
            esperando.current = resolve;
            setPidiendo({ corte, estado, opts });
        });
    }, [ocupadoId, escribir, ofrecerElCierre]);

    const dialogoDeEntrega = pidiendo ? (
        <EntregaDeCaja
            corte={pidiendo.corte}
            sala={nombreSala[pidiendo.corte.branch_id] || ''}
            ocupado={ocupadoId === pidiendo.corte.id}
            onEntregar={async ({ persona, vale }) => {
                const ok = await escribir(pidiendo.corte, pidiendo.estado, {
                    ...pidiendo.opts, recibidoPor: persona?.id, vale,
                });
                // Si falló, el diálogo SIGUE abierto: el vale no se gastó —la
                // transacción se revirtió entera— y el aviso ya dice qué pasó,
                // así que se puede firmar de nuevo o salir por «no hay quien
                // reciba». Cerrarlo obligaría a rehacer el conteo entero.
                if (ok) terminar(true);
            }}
            onSinEntrega={async (motivo) => {
                const ok = await escribir(pidiendo.corte, pidiendo.estado, {
                    ...pidiendo.opts, sinEntregaMotivo: motivo,
                });
                if (ok) terminar(true);
            }}
            /* Salir de acá deja el corte **sin confirmar ni descartar**, y hasta
             * hoy no lo decía nadie: la pantalla volvía a su sitio y el corte
             * quedaba PENDIENTE en silencio. Es la mitad de lo que le pasó a
             * Salud 1 —el corte de las 21:17 del 5-sep— y el aviso es lo único
             * que separa «decidí no firmarlo» de «creí que ya estaba». */
            onClose={() => {
                showToast?.('El corte quedó sin resolver',
                    'No se confirmó ni se descartó. Mientras siga así no se puede '
                    + 'hacer otro corte ni cerrar el día.', 'warning', 9000);
                terminar(false);
            }}
        />
    ) : null;

    /* El cierre del día, ofrecido en el acto. Va en el MISMO nodo que la
     * entrega y no en un segundo valor de retorno: las cinco pantallas que usan
     * el hook ya pintan éste, y una prop nueva que hay que acordarse de
     * enchufar es una prop que alguna se olvida — y el modo de falla sería
     * mudo, igual que el de la entrega (el diálogo no aparece y quien confirmó
     * se queda esperando para siempre). */
    const dialogos = (
        <>
            {dialogoDeEntrega}
            {cerrando && (
                <CerrarElDiaAhora
                    sala={nombreSala[cerrando.branch_id] || ''}
                    hora={hora12(cerrando.hora)}
                    ocupado={cerrandoOcupado}
                    error={errorDelCierre}
                    onCerrar={async () => {
                        setCerrandoOcupado(true);
                        setErrorDelCierre(null);
                        const r = await cerrarElDia(cerrando.branch_id);
                        setCerrandoOcupado(false);
                        if (r?.error?.ingresosSinCaja) {
                            // Lo frena dinero sin confirmar: se resuelve en la
                            // lista de Efectivo, y ahí se lleva.
                            showToast?.('No se pudo cerrar el día', mensajeAmigable(r.error), 'error', 9000);
                            terminarCierre();
                            navigate(`/caja?tab=hoy&sala=${cerrando.branch_id}&pendientes=1`);
                            return;
                        }
                        if (r?.error) {
                            // El motivo se queda EN el diálogo: un aviso que se
                            // va solo, sobre un acto que no se deshace, deja a
                            // quien lo apretó sin saber si el día cerró.
                            setErrorDelCierre(mensajeAmigable(r.error));
                            return;
                        }
                        /* El `aviso` del servidor GANA sobre el mensaje de
                         * éxito: `operar-caja` contesta `ok: true` con un aviso
                         * cuando el día cerró y **no apareció el cierre**. Es lo
                         * mismo que hace `correr` en Mi caja, y por el mismo
                         * motivo: decir «quedó cerrado» encima de eso ya costó
                         * un cierre a mano en Salud 3. */
                        if (r?.aviso) showToast?.('Quedó algo pendiente', r.aviso, 'warning', 9000);
                        else showToast?.('El día quedó cerrado', nombreSala[cerrando.branch_id] || '', 'success');
                        terminarCierre();
                    }}
                    onDespues={terminarCierre}
                />
            )}
        </>
    );

    /* `dialogoDeEntrega` sigue siendo el nombre con el que las cinco pantallas
     * lo enchufan, y hoy trae los DOS diálogos. Renombrarlo era peor que el
     * nombre corto: una pantalla que se quedara con el nombre viejo recibiría
     * `undefined` y no pintaría nada — sin error, y con la confirmación
     * esperando una respuesta que nadie puede dar. */
    return { resolver, ocupadoId, dialogoDeEntrega: dialogos };
}
