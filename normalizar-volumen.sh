#!/bin/sh
set -u
export LC_ALL=C

OBJETIVO_LUFS=-15
PICO_MAXIMO_DBTP=-2

uso() {
    printf 'Uso: %s "/ruta/a/la/carpeta"\n' "$0"
    printf 'Guarda copias en normalizados/; omite las que ya existen.\n'
}

case "${1:-}" in -h|--help) uso; exit 0 ;; esac
if [ "$#" -ne 1 ]; then uso >&2; exit 2; fi
carpeta=$(CDPATH= cd -- "$1" && pwd -P) || exit 2
for herramienta in ffmpeg ffprobe; do
    command -v "$herramienta" >/dev/null 2>&1 || {
        printf 'Falta instalar %s.\n' "$herramienta" >&2
        exit 1
    }
done

temporal=$(mktemp -d "${TMPDIR:-/tmp}/topes-volumen.XXXXXX") || exit 1
trap 'rm -rf "$temporal"' 0
trap 'exit 130' INT
trap 'exit 143' TERM

valor() {
    awk -F '"' -v clave="$1" '$2 == clave { print $4 }' "$temporal/proceso.log"
}

analizar() {
    ffmpeg -nostdin -hide_banner -nostats -i "$1" -map 0:a:0 \
        -af "${2:+$2,}loudnorm=I=$OBJETIVO_LUFS:TP=$PICO_MAXIMO_DBTP:LRA=50:dual_mono=true:print_format=json" \
        -f null - >/dev/null 2>"$temporal/proceso.log"
}

normalizar() (
    archivo=$1
    destino=$2
    frecuencia=$(ffprobe -v error -select_streams a:0 -show_entries stream=sample_rate \
        -of default=noprint_wrappers=1:nokey=1 "$archivo") || return 1
    analizar "$archivo" "" || return 1
    nivel=$(valor input_i)
    pico=$(valor input_tp)
    case "$nivel $pico" in
        *inf*|*nan*|" " ) printf 'No se pudo medir la sonoridad.\n' >&2; return 1 ;;
    esac

    # Margen para los picos que puede agregar la codificación MP3.
    prefiltro=$(awk -v nivel="$nivel" -v pico="$pico" -v objetivo="$OBJETIVO_LUFS" \
        -v maximo="$PICO_MAXIMO_DBTP" -v frecuencia="$frecuencia" 'BEGIN {
            ganancia = objetivo - nivel
            techo = maximo - 0.8
            if (pico + ganancia > techo)
                printf "volume=%.4fdB,aresample=%d,alimiter=limit=%.8f:level=false:attack=5:release=50:latency=true,aresample=%d",
                    ganancia, frecuencia * 4, 10 ^ (techo / 20), frecuencia
        }') || return 1
    if [ -n "$prefiltro" ]; then analizar "$archivo" "$prefiltro" || return 1; fi

    filtro="loudnorm=I=$OBJETIVO_LUFS:TP=$PICO_MAXIMO_DBTP:LRA=50:dual_mono=true:linear=true"
    filtro="$filtro:measured_I=$(valor input_i):measured_TP=$(valor input_tp)"
    filtro="$filtro:measured_LRA=$(valor input_lra):measured_thresh=$(valor input_thresh):offset=$(valor target_offset)"
    ffmpeg -nostdin -hide_banner -v error -y -i "$archivo" -map 0:a:0 \
        -af "${prefiltro:+$prefiltro,}$filtro" -ar "$frecuencia" \
        -c:a libmp3lame -b:a 192k "$temporal/audio.mp3" 2>"$temporal/proceso.log" || return 1

    analizar "$temporal/audio.mp3" "" || return 1
    nivel=$(valor input_i)
    pico=$(valor input_tp)
    if ! awk -v nivel="$nivel" -v pico="$pico" -v objetivo="$OBJETIVO_LUFS" \
        -v maximo="$PICO_MAXIMO_DBTP" 'BEGIN {
            diferencia = nivel - objetivo
            exit !(nivel != "" && pico != "" && diferencia >= -0.5 && diferencia <= 0.5 && pico <= maximo)
        }'; then
        printf 'El resultado no cumple la sonoridad o el techo de picos.\n' >&2
        return 1
    fi
    mv "$temporal/audio.mp3" "$destino" || return 1
    printf 'OK: %s LUFS, %s dBTP\n' "$nivel" "$pico"
)

salida="$carpeta/normalizados"
errores=0
encontrados=0
for archivo in "$carpeta"/*.[mM][pP]3 "$carpeta"/.*.[mM][pP]3; do
    [ -f "$archivo" ] || continue
    encontrados=$((encontrados + 1))
    destino="$salida/${archivo##*/}"
    if [ -e "$destino" ]; then
        printf 'Omitido (ya existe): %s\n' "${archivo##*/}"
        continue
    fi
    mkdir -p "$salida" || exit 1
    printf 'Normalizando: %s\n' "${archivo##*/}"
    if ! normalizar "$archivo" "$destino"; then
        printf 'ERROR: %s\n' "${archivo##*/}" >&2
        tail -n 20 "$temporal/proceso.log" >&2
        errores=1
    fi
done
if [ "$encontrados" -eq 0 ]; then
    printf 'No hay archivos MP3 en esa carpeta.\n'
else
    printf 'Salida: %s\n' "$salida"
fi
exit "$errores"
