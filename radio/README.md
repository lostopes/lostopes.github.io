# Radio

Abrí `/radio/` y elegí **Agregar MP3**. La lista y las copias se guardan en IndexedDB en ese navegador. Con **Editar** podés ordenar y quitar canciones. Borrar los datos del sitio borra la biblioteca local. Conservá los originales.

Para compartir, elegí **Transmitir**: aparece el QR de la sala, y tocando el número de sala se vuelve a mostrar. El receptor escanea el QR con la cámara del teléfono o con **Recibir**, y la página entra sola a la sala. Si el navegador bloquea el sonido, el primer toque en la pantalla lo habilita. También puede escribir los 6 números de la sala. Sin Internet, en el QR tocá **Conectar sin Internet**: cada oyente escanea tu QR, te muestra uno de respuesta y vos lo escaneás. Cualquier persona con el código puede recibir el archivo actual y el siguiente. El receptor los usa en memoria durante la sesión. Compartí solo música que tengas permiso para distribuir.

Las descargas están habilitadas por defecto. Antes de transmitir, tocá el ícono de descarga para tacharlo y bloquear la descarga durante toda la sala. La opción controla el botón de descarga, y los oyentes reciben igualmente los datos de audio para reproducirlos. Al tocar la flecha se descarga el MP3 actual con su nombre original. Si el navegador ofrece **Compartir**, también podés guardarlo desde el menú del sistema. Para sumarlo a tu lista usá **Agregar MP3**.

En HTTPS o localhost, la primera visita con conexión prepara la aplicación para abrir sin Internet. Si abrís desde `file://` o localhost, el QR dirige a la versión publicada.

`player.js` y `player.css` contienen el reproductor común de Radio y la demo. `library.js` maneja la lista local y **Pasar la app**, y `transfer.js` decide qué MP3 enviar a cada oyente.

## Biblioteca de Copy

La conexión, el envío de archivos, el QR y la copia autónoma `radio.html` vienen de la biblioteca de Copy, en `vendor/copy/`. `vendor/copy/VERSION` indica la versión exportada. No edites esos archivos: los cambios se hacen en Copy y se exportan desde la raíz de este repositorio con:

```sh
bun /Users/hernaneche/dev/look-mom-no-servers/export-lib.js ./radio/vendor/copy connection transfer qr jsQR share
```

Si cambia la lista de archivos, actualizá también `index.html` y la lista `shell` de `sw.js`.

- `CopyConnection`: un canal de control JSON por oyente para la sincronización. Hay dos formas de conectar:
  - Con Internet, por el servidor público de PeerJS. El QR lleva un secreto aleatorio en el fragmento (`?radio=123456#secreto`), que no llega a ningún servidor. Los 6 números siguen sirviendo para entrar a mano, pero protegen menos: PeerJS ve el identificador de sala, que los incluye, así que cualquiera con el código entra como oyente.
  - Sin Internet, con dos QR por oyente (`CopyConnection.manual`): no se abre ninguna conexión a servidores.
- La conexión es siempre directa entre equipos. Radio pasa un servidor STUN (opción `stun`) para que equipos en redes distintas puedan encontrarse. STUN no transporta datos, pero ve la IP pública. TURN está prohibido: si no hay ruta directa, la conexión falla.
- `CopyTransfer`: un canal adicional por MP3 (el tema actual y el siguiente).
- `CopyQR` y `jsQR.js`: dibujan y leen los QR. Sin `jsQR.js` (como en la demo), **Recibir** pide el código y no se ofrece la conexión sin Internet.
- `CopyShare`: **Pasar la app** arma `radio.html` desde la caché o desde la propia copia, que puede volver a pasarse.

Las páginas que montan la radio cargan `connection.js`, `qrcode.js` y `qr.js` antes de `radio.js`. La biblioteca suma `transfer.js`, `jsQR.js` y `share.js`. Incluí las licencias de `vendor/copy/` en el despliegue.

### Versiones

`radio.js` declara `appVersion` (hoy 1). Subila solo ante cambios incompatibles en los mensajes de Radio. Al conectar, CopyConnection compara las versiones. Si no coinciden, la copia más nueva ofrece su `radio.html` por la misma conexión: quien envía lo confirma, quien recibe lo acepta y después lo guarda. Nada se abre ni se reemplaza solo, y la versión declarada no garantiza quién hizo el archivo. El identificador de sala (`<namespace>-copy-<código>`) debe seguir igual en versiones futuras.

### Limitaciones

- Sin Internet, los equipos tienen que estar en la misma red, por ejemplo un router o un teléfono como punto de acceso. Si la red aísla a los clientes o bloquea mDNS, no conectan.
- En datos móviles o con NAT simétrico, STUN no siempre logra una conexión directa, y sin TURN no hay alternativa.
- La conexión sin Internet necesita leer el QR de respuesta con la cámara del emisor, o pegar el código si no hay cámara. Cada oyente hace su propio intercambio.
- Desde `file://`, el QR de dos pasos lleva solo el código (sin dirección web): hay que escanearlo desde **Recibir**, no desde la cámara del sistema.
- Las copias anteriores al saludo de versión no pueden recibir la actualización por la sala. Hay que pasarles `radio.html` como cualquier archivo.
- `radio.html` pesa unos 930 KB: CopyShare guarda cada script dos veces, una para ejecutarlo y otra para volver a armar la copia, y el lector de QR ocupa 257 KB.
- La demo solo ofrece la conexión con Internet, porque descarga los MP3 de la web.

## Reutilizar la sincronización con una lista web fija

Copiá `radio.js` y `vendor/copy/` junto a tu página e incluí este bloque. No requiere compilación.

```html
<div id="radio"></div>
<script src="vendor/copy/connection.js"></script>
<script src="vendor/copy/qrcode.js"></script>
<script src="vendor/copy/qr.js"></script>
<script src="radio.js"></script>
<script>
  Mp3Radio.mount(document.getElementById("radio"), {
    namespace: "mi-lista",
    tracks: ["audio/uno.mp3", "audio/dos.mp3"]
  });
</script>
```

**Transmitir** empieza la lista y muestra un QR con un enlace a la página, el parámetro `radio` con seis dígitos y un secreto en el fragmento. El oyente lo abre con cualquier lector QR y entra solo; si el navegador bloquea el sonido, el primer toque lo habilita. También puede abrir la misma página y escribir el código en **Recibir**. Para corregir el eco, cada oyente puede adelantar o retrasar el audio en pasos de 5 ms.

## Configuración

- Usá el mismo `namespace` y la misma lista en el mismo orden en todos los dispositivos. Elegí un nombre distinto para cada lista, con letras sin acentos, números y guiones.
- El QR usa la dirección actual. Si probás desde `file://` o `localhost`, indicá en `pageURL` una dirección accesible desde los teléfonos con la misma integración instalada.
- Los MP3 se descargan en cada equipo. Deben ser accesibles por HTTP o HTTPS y permitir CORS si están en otro origen. Las bibliotecas están en `vendor/copy/`. Con Internet, los equipos se encuentran mediante el servidor público de PeerJS. El código de sala permite entrar a quien lo conozca.
- El reproductor avanza en orden y se detiene al final. La sincronía acústica depende de la latencia de cada equipo.

## Integración con controles propios

Estas opciones son adicionales a `tracks` y `namespace`. La página de Los Topes muestra una integración completa.

| Opción | Uso |
| --- | --- |
| `beforeStart()` | Pausar el reproductor local y devolver `{ id, pos, active }`. Por defecto se reproduce el tema de índice 0 desde el segundo 0. |
| `start(session)` | Guardar la sesión para controlar la reproducción. |
| `lock(locked)` | Deshabilitar los controles durante la conexión y en los receptores. |
| `select(id)`, `playing(active)`, `progress()` | Actualizar la canción, el estado de reproducción y el tiempo. |
| `ended()` | Sustituir el avance automático por la lógica propia de la lista. |
| `resize()` | Recalcular el espacio de los controles. |
| `exit(position)` | Volver al reproductor local en la posición indicada en segundos. |
| `stun` | Lista de URLs `stun:`. Por defecto usa el servidor público de Google. `[]` limita las conexiones a la red local. |
| `appFile()` | Devolver el `radio.html` preparado con CopyShare para ofrecerlo a copias de otra versión. |

El emisor puede usar `session.play()`, `session.pause()`, `session.select(indice, true)` y asignar `session.currentTime` en segundos. Ambos pueden consultar `index`, `paused`, `duration`, `currentTime` y `receiving`, o salir con `session.leave()`.
