# Radio

Abrí `/radio/` y elegí **Agregar MP3**. La lista y las copias se guardan en IndexedDB en ese navegador. Con **Editar** podés ordenar y quitar canciones. Borrar los datos del sitio borra la biblioteca local. Conservá los originales.

Para compartir, elegí **Transmitir** y **Ver QR**. El receptor abre el enlace y toca **Recibir**, o ingresa el código manualmente en su propia página. Cualquier persona con el código puede recibir el archivo actual y el siguiente. El receptor los usa en memoria durante la sesión. Compartí solo música que tengas permiso para distribuir.

Las descargas están habilitadas por defecto. Antes de transmitir, tocá el ícono de descarga para tacharlo y bloquear la descarga durante toda la sala. La opción controla el botón de descarga, y los oyentes reciben igualmente los datos de audio para reproducirlos. Al tocar la flecha se descarga el MP3 actual con su nombre original. Si el navegador ofrece **Compartir**, también podés guardarlo desde el menú del sistema. Para sumarlo a tu lista usá **Agregar MP3**.

En HTTPS o localhost, la primera visita con conexión prepara la aplicación para escuchar sin Internet. Las salas requieren Internet. Si abrís desde `file://` o localhost, el QR dirige a la versión publicada.

`player.js` y `player.css` contienen el reproductor común de Radio y la demo. `library.js` maneja la lista local y `transfer.js` envía fragmentos de MP3 por WebRTC.

## Reutilizar la sincronización con una lista web fija

Copiá `radio.js` junto a tu página e incluí este bloque. No requiere compilación.

```html
<div id="radio"></div>
<script src="radio.js"></script>
<script>
  Mp3Radio.mount(document.getElementById("radio"), {
    namespace: "mi-lista",
    tracks: ["audio/uno.mp3", "audio/dos.mp3"]
  });
</script>
```

**Transmitir** empieza la lista. **Ver QR** genera en el navegador un enlace a la página con el parámetro `radio` y seis dígitos. El oyente lo abre con cualquier lector QR y toca **Recibir** para habilitar el audio. También puede abrir la misma página y escribir el código en **Recibir**. Para corregir el eco, cada oyente puede adelantar o retrasar el audio en pasos de 5 ms.

## Configuración

- Usá el mismo `namespace` y la misma lista en el mismo orden en todos los dispositivos. Elegí un nombre distinto para cada lista, con letras sin acentos, números y guiones.
- El QR usa la dirección actual. Si probás desde `file://` o `localhost`, indicá en `pageURL` una dirección accesible desde los teléfonos con la misma integración instalada.
- Los MP3 se descargan en cada equipo. Deben ser accesibles por HTTP o HTTPS y permitir CORS si están en otro origen. La página necesita Internet para cargar PeerJS y el generador QR desde jsDelivr y para conectar los equipos mediante PeerServer Cloud. El código de sala permite entrar a quien lo conozca.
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

El emisor puede usar `session.play()`, `session.pause()`, `session.select(indice, true)` y asignar `session.currentTime` en segundos. Ambos pueden consultar `index`, `paused`, `duration`, `currentTime` y `receiving`, o salir con `session.leave()`.
