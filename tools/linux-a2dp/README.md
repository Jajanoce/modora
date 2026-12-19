# Prototipo de compatibilidad GStreamer para A2DP de bluez en Linux

Prototipo acotado para la tarea T2 de **INC-AUDIO-BT-001** (especificaciones S4/S6/S7). Es una
solución temporal opcional, local al proceso, para el fallo aislado de sincronización de reloj entre
`clocksync`/`pulsesink` de GStreamer en una ruta A2DP de PipeWire. No forma
parte de Modora Core, no cambia la configuración global, no instala
nada y no reproduce audio.

## Evidencia en la que se basa

- L4/L5 reprodujeron el corte exclusivo de Bluetooth fuera de Core con un pipeline de GStreamer
  `clocksync` + `pulsesink`.
- L6 acotó el fallo a la interacción con `clocksync`; los cambios de frecuencia de muestreo y de
  tamaño de bloque no fueron concluyentes.
- L7 cambió solo el sink de Pulse a `slave-method=none` y devolvió ambas capturas del monitor BT
  a 16 ventanas con tono positivo; el `pipewiresink` nativo también funcionó, mientras que desactivar
  solo el proveedor de reloj de Pulse no lo hizo.

Eso aísla la interacción que falla en la sincronización de reloj de GStreamer y
el esclavizado del sink de Pulse en esta ruta A2DP. Este tracer aplica la versión
más acotada y local al proceso de ese ajuste. No asigna responsabilidad upstream
y no se ofrece como una corrección de la causa raíz.

## Contrato de activación voluntaria

El tracer permanece inactivo salvo que **todas** estas condiciones se cumplan antes de que arranque el proceso:

1. `GST_TRACERS=modoraa2dp` habilita explícitamente este tracer.
2. `MODORA_GST_A2DP_COMPAT=1` lo activa explícitamente. Cualquier otro valor (incluidos
   `0`, `true` o sin definir) mantiene el comportamiento original.
3. `PULSE_SINK` coincide con uno de estos patrones de nombre de sink Bluetooth,
   sin distinguir mayúsculas y minúsculas después de recortar espacios:
   - `bluez_output.*`: nomenclatura de salida bluez de PipeWire, p. ej.
     `bluez_output.00_11_22_33_44_55.1`
   - `bluez_sink.*.a2dp_sink`: nomenclatura del sink A2DP de PulseAudio, p. ej.
     `bluez_sink.00_11_22_33_44_55.a2dp_sink`

USB/ALSA, los índices numéricos, `@DEFAULT_SINK@` y los nombres `bluez_sink.*`
que no son A2DP no coinciden. `bluez_output.*` por sí solo no demuestra el perfil activo;
actívalo solo después de confirmar que la salida de PipeWire seleccionada usa A2DP.

Cuando se superan esas condiciones, el tracer registra un hook `element-new` de GStreamer.
Para cada elemento creado, primero comprueba el nombre de la fábrica del elemento y retorna
salvo que la fábrica sea exactamente `pulsesink`. Solo entonces se asigna `none` a
`slave-method` (valor de enum 2). `pipewiresink`, `clocksync` y cualquier otro elemento
quedan intactos.

Como `element-new` se despacha después de que existen el elemento y la fábrica, pero
antes de que se apliquen las propiedades de construcción de la fábrica, una propiedad pasada
explícitamente por la aplicación al construirlo sigue teniendo prioridad. Un ajuste de la aplicación
aplicado después de la creación también tiene prioridad. Esto es un valor por defecto de compatibilidad, no
una anulación de la elección explícita de una aplicación.

## Archivos

- `gstmodoraa2dp.c`: el plugin del tracer (tracer `modoraa2dp` en
  `libgstmodoraa2dp.so`).
- `pulsesink-getter.c`: sonda estática: crea un elemento de la fábrica en estado NULL
  e imprime su enum `slave-method`. Si se proporciona un archivo de plugin explícito,
  verifica que la fábrica provenga de ese archivo.
- `run-selftest.sh`: compila ambos en un directorio temporal nuevo fuera del
  worktree, ejecuta la matriz de condiciones y elimina su directorio temporal.

## Compilación y autoprueba

La autoprueba solo construye elementos, lee propiedades y termina. No hay ninguna
llamada a `gst_element_set_state()`, ninguna conexión a PulseAudio/PipeWire, ninguna reproducción
y ninguna prueba audible. En este equipo, `pulsesink` vive en un directorio de plugins
extraído de `gst-plugins-good`, así que apunta la prueba hacia él:

```bash
PULSESINK_PLUGIN=/path/to/libgstpulseaudio.so ./run-selftest.sh
```

`PULSESINK_PLUGIN` acepta rutas absolutas y rutas relativas al directorio del
shell que lo invoca. Cuando está definido, la prueba falla si una sonda carga un plugin distinto.
Si `pulsesink` está instalado en la ruta normal de plugins de GStreamer, omite la
variable. El script compila dentro de `mktemp -d`, revisa los diagnósticos del tracer
en busca de filtraciones del nombre sin procesar del sink y limpia lo que creó.

Observado en GStreamer 1.28.9 con el plugin pulse extraído de
`gst-plugins-good` 1.28.9:

```text
preflight: factory=pulsesink slave-method=skew(1)
INFO: stock pulsesink baseline (no tracer, opt-in BT env): skew(1)
PASS: control_gate_off                 skew(1)
PASS: target_opt_in_bt                 none(2)
PASS: baseline_opt_in_usb              skew(1)
PASS: baseline_opt_in_no_pulse_sink    skew(1)
PASS: target_opt_in_pulse_naming       none(2)
PASS: baseline_hfp_not_matched         skew(1)
PASS: baseline_opt_in_not_exactly_1    skew(1)
RESULT: PASS (7 gating cases; no playback, no state change)
```

La ejecución en ROJO antes de implementar el hook falló exactamente en el caso objetivo
con `expected none(2), got skew(1)`; todos los casos de referencia ya coincidían.
El valor por defecto original de `pulsesink` en esta versión es `skew(1)`, así que la
aserción del caso objetivo no es vacía.

Para compilar un plugin para un wrapper sin la autoprueba:

```bash
cc -O2 -fPIC -shared -o /path/to/libgstmodoraa2dp.so gstmodoraa2dp.c \
  $(pkg-config --cflags --libs gstreamer-1.0 gstreamer-audio-1.0)
```

Luego lanza el proceso objetivo con, por ejemplo:

```bash
GST_PLUGIN_PATH=/path/to \
GST_TRACERS=modoraa2dp \
GST_DEBUG=modora-a2dp-compat:4 \
MODORA_GST_A2DP_COMPAT=1 \
PULSE_SINK=bluez_output.00_11_22_33_44_55.1 \
  ./target
```

`GST_DEBUG` es opcional. Usa la categoría de depuración `modora-a2dp-compat`, no el
nombre del tracer `modoraa2dp`. Busca `active for a matching Bluetooth sink name`
y, cuando el hook cambia una propiedad, `set … slave-method`. Los mensajes de inactividad
distinguen una activación sin definir de un valor rechazado; el tracer no registra el
nombre sin procesar del sink ni el valor de activación.

Esto es solo documentación de un wrapper local al proceso. Integrarlo en el
arranque de Core, en el empaquetado o en los valores por defecto queda fuera de esta tarea y sigue siendo una
decisión del nivel superior o humana (S6).

## Detalles verificados de la API de GStreamer

Verificado contra las cabeceras y el comportamiento en ejecución de GStreamer 1.28.9:

- `gst_tracing_register_hook()` debe llamarse sobre la instancia del tracer desde la
  función `init` del tracer. Pasar `GST_TRACER_CLASS(klass)` desde `class_init`
  no compila en 1.28.9 porque el parámetro es `GstTracer *`.
- La firma del hook `element-new` es
  `(GstTracer *tracer, GstClockTime ts, GstElement *element)`. Una sonda descartable
  recibió `GST_IS_ELEMENT(element) == 1`, el nombre de elemento esperado y
  `factory=pulsesink`, y un `GstClockTime` válido, lo que confirma el orden de los argumentos
  en tiempo de ejecución.
- `element-new` se despacha antes de que `gst_element_factory_create_with_properties`
  aplique sus propiedades de construcción, y después de que `pulsesink` tenga su valor por defecto
  `slave-method=skew(1)`.
- Los valores de `GstAudioBaseSinkSlaveMethod` en esta versión son `resample(0)`,
  `skew(1)`, `none(2)`, `custom(3)`; `gst_util_set_object_arg(...,
  "slave-method", "none")` produce `none(2)` y persiste después de que la fábrica
  retorna.

## Limitaciones

- Esto solo cubre la fábrica `pulsesink` de GStreamer. La ruta nativa
  `pipewiresink` autodetectada de WebKit, el ranking de plugins de GStreamer a nivel de sistema y cualquier
  reproducción que no use GStreamer se dejan deliberadamente sin cambios.
- La activación se aplica a cada `pulsesink` creado en ese proceso, incluido un
  pulsesink apuntado explícitamente a otro dispositivo. Está pensada para un
  proceso cuya salida de audio es la ruta A2DP seleccionada, no como una política general
  para varios dispositivos.
- Requiere un entorno de wrapper explícito y reiniciar el proceso. No
  modifica Core, PipeWire, WirePlumber, PulseAudio ni la configuración global de GStreamer.
- La coincidencia por nombre de bluez es una heurística estática. El nombre `bluez_output.*` de PipeWire
  no codifica el perfil; el `PULSE_SINK` explícito del usuario más la activación es
  la afirmación de que esta es la salida A2DP deseada.
- Aquí no se realiza ninguna verificación audible ni con transductores. T3 sigue siendo responsable
  de la verificación física de la reproducción por BT y USB y de documentarla.
- El hook se registra una sola vez al inicializar el tracer; cambiar
  `MODORA_GST_A2DP_COMPAT` o `PULSE_SINK` después de `gst_init()` no tiene efecto.
