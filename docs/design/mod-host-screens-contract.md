# Pantallas de Mod Host v3: notas del contrato

Las lecturas y escrituras de pantallas son comandos síncronos de Tauri, igual que los demás comandos administrativos de Mod Host. Esta nota registra ese comportamiento de despacho, la regla de permisos de la raíz del almacén en Unix, el límite entre la protección contra intercambio de enlaces simbólicos y los cambios externos al almacén privado de la app, el límite de tamaño de los documentos y la compatibilidad con el esquema 1.

## Comandos síncronos de pantallas

`mod_host_screen_load`, `mod_host_screen_create`, `mod_host_screen_edit`, `mod_host_screen_delete` y `mod_host_screen_select` se declaran con `#[tauri::command]` en [`runtime.rs`](../../src-tauri/src/mod_host/runtime.rs), igual que los demás comandos administrativos (`mod_host_get_snapshot`, `mod_host_list`, `mod_host_install`, `mod_host_set_settings` y otros). Solo los comandos `mod_host_process_*` usan `#[tauri::command(async)]`.

El despacho síncrono en Rust es independiente de la API del frontend: `invoke()` de Tauri sigue devolviendo una Promise, que se resuelve cuando el comando devuelve su resultado o su error. Como el cuerpo del comando realiza la revalidación del paquete y la E/S de los archivos de registros durante el despacho síncrono en el hilo principal, un trabajo de sistema de archivos que pueda bloquear puede retrasar el manejo de eventos nativos hasta que termine. Este contrato no incluye IPC de pantallas asíncrono ni fuera del hilo principal.

## Raíz del almacén en Unix

En Unix, la app crea la raíz del almacén (`mods/v1` dentro del directorio de datos de la app por usuario) con modo `0700` y rechaza bits de permiso de grupo u otros sobre ella. En [`store.rs`](../../src-tauri/src/mod_host/store.rs), la ruta de registros de Unix abre esa raíz para lectura y recorre `data/<mod>/screens` un componente a la vez con `O_NOFOLLOW`; cada directorio descendiente abierto debe pertenecer al usuario actual y tener modo `0700`.

Una raíz de almacén sin permiso de lectura para el propietario, como el modo `0300` (escritura y búsqueda, sin lectura), no es una configuración compatible: en una ejecución normal sin privilegios, las cargas y guardados de registros en Unix necesitan permiso de lectura del propietario para abrir la raíz, y fallan de forma cerrada con `E_STORAGE` en lugar de tener éxito o tratar los datos como ausentes.

## Directorios privados y reubicación

Las carpetas del almacén de registros son privadas de la app. Los cambios externos, los movimientos o renombrados en vivo y las restauraciones de esas carpetas mientras la app está en ejecución no están soportados y quedan fuera del modelo de amenazas.

En Unix, la ruta de registros fija los directorios verificados mediante descriptores y realiza las lecturas, la creación de directorios, la preparación, el renombrado y la limpieza de forma relativa a esos descriptores. Eso cierra los intercambios por enlace simbólico de la raíz, de los ancestros de `data/<mod>/screens` y del archivo de registros; no es una protección contra la reubicación en vivo. Si otro proceso renombra o mueve el directorio `screens` verificado mientras hay un guardado en curso, el guardado fijado igual puede terminar con éxito en el directorio movido e informar éxito.

## Límite de tamaño del documento y margen heredado

El host del esquema 1 escribía como máximo 1 MiB (`1,048,576` bytes) por documento. El host actual lee y serializa hasta exactamente 1 MiB + 30 bytes (`1,048,606` bytes); el almacén también rechaza un archivo más grande que eso antes de leerlo completo. Los 30 bytes son exactamente el campo `nextId` más ancho, `,"nextId":18446744073709551615`, independientemente de cómo se maneje un contador agotado. Esos 30 bytes dan espacio para el campo añadido en sí cuando el resto del contenido serializado no cambia, no para el crecimiento que introduzca una operación de escritura. Un documento que supera el límite se reporta al cargarlo como incompatible con el motivo `E_RECORD_LIMIT`, y la serialización rechaza un resultado que supera el límite con `E_RECORD_LIMIT`.

Un documento dentro del límite ampliado todavía puede cargarse, pero una escritura explícita posterior que componga un resultado serializado más grande puede toparse con `E_RECORD_LIMIT`. La serialización ocurre antes de la publicación, así que ese fallo deja sin cambios los bytes ya almacenados. El límite ampliado no es una promesa de que todo documento cercano al límite pueda reescribirse; solo se publica una escritura cuyo resultado serializado cabe.

## Compatibilidad con el esquema 1 y reversión

La conversión del esquema 1 ocurre solo en memoria. La carga no reescribe el archivo: convierte el documento en memoria, conserva los registros y la selección existentes e inicializa el contador a partir del sufijo `r{n}` más alto almacenado (el host del esquema 1 no tenía borrado). Una escritura rechazada antes de la publicación (revisión obsoleta, fallo de validación o límite de tamaño) deja intactos los bytes del esquema 1. Una escritura explícita real aplica sus efectos solicitados a ese documento y, si la publica, guarda el esquema 2 en la revisión siguiente.

Un binario que solo admite el esquema 1 no puede leer documentos del esquema 2. Por eso, revertir el binario después de un guardado en esquema 2 no degrada ni restaura los datos guardados. Este contrato no define ningún procedimiento de degradación ni de restauración en vivo, y revertir solo el binario no reescribe ningún dato almacenado.
