# Unir dos fichas de un cliente cuando las dos existen en la caja

**Diseño. Nada de esto está construido ni aprobado.** Escribir en la caja necesita
el sí del usuario, y el primer caso se mira en vivo.

## El problema

Una persona está dos veces en la caja, con el mismo DUI y dos números. Sus
compras, sus puntos y sus créditos quedan repartidos. Hoy el portal sólo une una
ficha **sin** número con otra que sí lo tiene (`fusionar_cliente_duplicado`, que
contesta `HUERFANA_YA_EMPAREJADA` cuando las dos tienen).

Medido en producción el 2026-12-22, por DUI repetido entre fichas con número:

| | |
|---|---|
| DUI repetidos | 162 (328 fichas) |
| con compras en las dos en 90 días | 36 |
| con puntos en las dos | 49 |
| con crédito con saldo | 1 |
| nombre parecido | 114 |
| nombre muy distinto | 7 |

Los 7 de nombre muy distinto pueden ser un DUI mal escrito: son dos personas
hasta que alguien vea el documento.

## Qué ficha queda

Lo propone el portal y lo confirma una persona, viendo las dos lado a lado:

1. La que tiene crédito con saldo. El crédito vive en la caja y no se muda.
2. La que tiene la app abierta.
3. La de la compra más reciente.
4. La de más compras.

En el caso que originó esto (mismo DUI, nombres parecidos, sin crédito y sin
app), queda la de 11 compras, la última en diciembre, que además tiene los
puntos. Deja de usarse la de 3 compras, la última en julio.

## Cuándo no se une

- El DUI no es el mismo, o el nombre no se parece y nadie vio el documento.
- La que se va tiene un crédito con saldo, una preventa sin finalizar, una
  reserva activa o un cobro sin confirmar.
- Alguna es contribuyente y la otra no, o tienen NIT o NRC distintos.
- Alguna es el cliente de mostrador, está anonimizada o ya se unió a otra.
- La que se va tiene cambios pendientes de llegar a la caja.

## Los pasos

1. **Ver.** La pantalla muestra las dos y lo que se movería. No escribe nada.
2. **Portal, en una sola operación.** Mueve el historial, une los puntos con
   `puntos_unir_cuentas_sistema` y deja la otra deshabilitada con
   `fusionada_en_id`. **Conserva su número de la caja.** Guarda cada fila movida.
3. **Caja.** A la ficha que se va se le cambia el nombre a
   `NO USAR - VER CLIENTE <número>` y se le quita el DUI. Se relee para comprobar
   que quedó. Si falla, el portal ya está unido y el paso queda pendiente a la
   vista, con un botón para reintentar.

El paso 2 va antes: si la caja falla, el dinero y los puntos ya están bien.

## Cómo se evita que le sigan vendiendo

- **En la caja:** el nombre nuevo se ve al buscar, y el DUI ya no la encuentra.
- **En el portal:** una ficha deshabilitada no sale en los buscadores.
- **Si aun así le venden:** la venta queda en la ficha buena. La entrada de
  ventas (`upsert_customers_v2`) ya pasa por `cliente_vigente`, por nombre y por
  número; hoy ninguna venta está en las 58 deshabilitadas. Con el nombre nuevo,
  la venta se reconoce por el número. Falta el mismo paso en dos búsquedas por
  número de `preventa-caja` (crédito con convenio y envío a Hacienda).
- Los créditos nuevos a nombre del número viejo hay que revisarlos aparte: su
  espejo no usa `cliente_vigente`.
- Se avisa a administración, para saber qué sucursal la sigue usando.

## Cómo se deshace

- Una tabla nueva guarda, por unión, cada fila movida (tabla, fila, valor
  anterior), la ficha completa antes y lo que decía la caja.
- Deshacer devuelve **esas** filas y restaura el nombre y el DUI en la caja. Lo
  comprado después de unir se queda en la que quedó.
- **Los puntos sólo vuelven si no se usó ninguno desde la unión.** Si se usaron,
  se reparten a mano con un ajuste.
- Las filas únicas por cliente que chocaron (foto, código, chat) no se mueven:
  se quedan en la deshabilitada y vuelven solas. El chat es la excepción: hoy
  junta los dos hilos y borra uno. Aquí se quedaría sin juntar.

## Lo que hay que averiguar antes de construir

1. **La caja no desactiva: elimina.** Leído el 2026-12-22 en su lista de
   clientes: el menú tiene Editar, Eliminar, Ver Detalle y Ver Compras.
   «Eliminar» no se probó ni se abrió: no se sabe qué hace con las facturas de
   ese cliente ni si tiene vuelta atrás. Mientras no se sepa, no se usa y queda
   el cambio de nombre.
2. **Si reimprimir una factura vieja usa el nombre actual.** No se puede saber
   leyendo la lista: hay que preguntarle al proveedor de la caja o ver una
   reimpresión. Si es así, cambiarle el nombre cambia lo que sale impreso de sus
   facturas anteriores, y conviene sólo quitarle el DUI. Lo ya enviado a Hacienda
   no cambia.
3. **Si la caja acepta guardar sin DUI** y si rechaza un DUI repetido.
4. **Que el espejo de la noche no traiga «NO USAR…» al portal** ni vuelva a
   llenar el DUI: tiene que saltarse las deshabilitadas.
5. **Tablas que la unión de hoy no mueve** y aquí sí importan: saldo a favor,
   reclamos, premios, recetas, convenios y sus beneficiarios, familiares, compras
   sin cuenta, dispositivos, tarjeta de Google y médico ligado. Se decide una por
   una. La prueba tiene que fallar si aparece una tabla nueva sin decidir.

## Orden propuesto

1. Que las búsquedas por número que faltan lleven a la ficha vigente. Sirve sola
   y no une nada. `preventa-caja` se toca sólo cuando Integración lo autorice.
2. La función del portal con su deshacer, probada en el entorno de pruebas.
3. Preguntarle al proveedor de la caja los puntos 1 a 3.
4. Un caso real, con el usuario mirando.
5. Las 114 de nombre parecido, de a pocas. Nunca de forma automática.

## Lo que decide el usuario

- Si se escribe en la caja, y con qué texto.
- Quién puede unir.
- Si se hace sólo cuando aparece un caso o se revisa la lista completa.
