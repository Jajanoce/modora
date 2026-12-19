# Interfaz de la app Modora

La app usa rellenos neutros en capas, controles compactos y un único acento azul. La forma y la jerarquía provienen del color de fondo, el espaciado y las esquinas redondeadas. Los controles y paneles en reposo no necesitan bordes visibles.

Estas reglas cubren la app principal, la configuración, el overlay de escritorio, la documentación y sus menús y diálogos portados. La documentación comparte los tokens y componentes de la app; el sitio de marketing y las páginas legales conservan su propia hoja de estilos y su propio diseño.

## Estilos compartidos

- `src/app.css` contiene la importación de Tailwind (preflight y `sr-only`), los reinicios globales, la selección, el límite de movimiento reducido, la barra de desplazamiento y los tokens compartidos por el sitio y la app: colores de estado, estadísticas, nivel y ánimo, fuentes y `--ease-brand`.
- `src/lib/styles/app-theme.css` contiene la paleta de la app, la tipografía, la escala de radios, la familia `.btn` y los valores por defecto del foco.
- `src/lib/styles/app-controls.css` contiene los campos y sus ayudantes de diseño, los selects, los desplegables, los deslizadores, las casillas y radios nativos, las insignias, los paneles flotantes y los diálogos.
- `src/routes/app/settings/settings-page.css` contiene la columna de configuración, el encabezado de página, el panel de sección y la única familia `setting-row`.
- `src/lib/styles/site.css` contiene el sitio de marketing y las páginas legales: su paleta, escala de radios y sombras, botones tipo píldora y de portada, grano, tipografía japonesa, transiciones de vista y prosa legal. Las rutas de inicio, descarga y legales lo importan.
- `src/lib/styles/prose.css` contiene la prosa de la documentación (`.docs-site .prose`) y los colores de código de Shiki.
- El alcance `html:has(.app, .overlay-app, .docs-site)` incluye el contenido portado al cuerpo del documento y deja de aplicarse fuera de la app y la documentación.
- Los componentes consumen tokens. No añadas colores hexadecimales por componente ni dupliques el estilo de los controles compartidos. Mantén los colores semánticos de estado, las categorías del grafo y los medios creados por autores separados de los colores de la interfaz.

## Paleta

| Propósito | Claro | Oscuro |
| --- | --- | --- |
| Lienzo, `--bg-page` | `#FCFCFC` | `#0A0A0A` |
| Panel, `--bg-primary` | `#F3F3F5` | `#171717` |
| Panel anidado, `--bg-secondary` | `#EAEAEC` | `#222222` |
| Neutro fuerte, `--bg-tertiary` | `#D4D4DA` | `#363636` |
| Control, `--control-bg` | `#E7E7EB` | `#292929` |
| Hover, `--control-hover` | `#DCDCE2` | `#343434` |
| Control presionado, `--control-selected` | `#CDCDD5` | `#424242` |
| Pestaña seleccionada, `--selection-bg` | `#FFFFFF` | `#3A3A3A` |
| Menú o diálogo elevado | `#FFFFFF` | `#232323` |
| Texto principal, `--text-primary` | `#27272A` | `#F5F5F5` |
| Texto secundario, `--text-secondary` | `#63636D` | `#909090` |
| Azul principal, `--accent` | `#04B2FD` | `#04B2FD` |
| Texto e iconos sobre azul, `--accent-contrast` | `#0A0A0A` | `#0A0A0A` |
| Texto azul sobre rellenos neutros, `--accent-text` | `#006BA1` | `#04B2FD` |
| Superficie de error, `--color-error-bg` | `#FCEBEC` | `#301214` |
| Texto de error sobre esa superficie, `--color-error-text` | `#C10007` | `#FF6467` |
| Insignia de error con relleno, `--color-error-fill` | `#E7000B` | `#E7000B` |
| Texto sobre el relleno de error, `--color-error-contrast` | `#FFFFFF` | `#FFFFFF` |

`--text-tertiary` es un alias de `--text-secondary`; no existe una tercera intensidad de texto. El texto secundario supera 4.5:1 sobre el lienzo, el panel, la barra lateral, el panel anidado y los rellenos de controles en ambos temas.

Usa el mismo azul en ambos temas. El blanco solo alcanza 2.39:1 sobre él, por debajo tanto del mínimo de 4.5:1 para texto como del de 3:1 para gráficos, así que todo lo que se dibuja sobre el azul usa `--accent-contrast`: el texto y los iconos de los botones principales, el pulgar de un interruptor activo, las marcas de las casillas y los puntos de los radios. Usa `--accent` para rellenos, anillos, deslizadores e interruptores, y `--accent-text` para texto azul y enlaces. Deriva los colores de hover y los velos tenues de foco a partir del acento. Los mensajes de error van sobre `--color-error-bg` con `--color-error-text`; las insignias con relleno y los botones destructivos usan `--color-error-fill` con blanco.

Admite las preferencias clara, oscura y del sistema. Los cambios de tema deben aplicarse a los menús abiertos y sincronizarse entre la ventana principal y la del overlay.

## Forma, espaciado y tipografía

Usa la fuente sans serif del sistema. Las etiquetas de los controles suelen ser de 14px con una altura de línea de 20px. Las descripciones son de 13px; los encabezados de grupo son de 14px y atenuados; los encabezados de página son de 20px. Usa mayúsculas y minúsculas normales y evita el espaciado decorativo entre letras.

Las esquinas provienen de una sola escala: `--radius-badge` 4px, `--radius-control` 8px, `--radius-panel` 12px y `--radius-dialog` 18px. Los nombres antiguos `--radius-xs`, `--radius-md`, `--radius-lg` y `--radius-xl` son alias de esos pasos; `--radius-sm` (6px) está fuera de la escala y se conserva solo por quienes todavía lo usan. Reserva las formas circulares para las pistas de interruptores, los controles de radio, los puntos de estado y las ilustraciones que las requieran.

Los controles de escritorio miden 32px de alto, con variantes compacta de 28px y grande de 36px. Los controles táctiles tienen áreas de al menos 44px. Los grupos de configuración usan 16px de relleno, reducido a 12px en pantallas estrechas. Separa los grupos entre 24 y 28px.

Los paneles usan rellenos neutros. Los tokens de borde en reposo son transparentes. Usa sombras para separar los menús y diálogos flotantes del contenido que tienen debajo. Evita degradados brillantes, reflejos interiores y resplandores decorativos en los controles comunes.

## Botones y selección

Usa `Button.svelte` o las clases compartidas `.btn`:

- Las acciones principales usan el relleno azul con texto e iconos oscuros.
- Las acciones secundarias usan un relleno neutro, con rellenos distintos para hover y presión.
- Las acciones fantasma empiezan transparentes y adquieren un relleno neutro al pasar el cursor.
- Las acciones destructivas usan el relleno de error con texto blanco y requieren el comportamiento de confirmación existente.
- Las acciones de icono usan el tamaño compartido de botón de icono y un nombre accesible.

Usa `Switch.svelte` para valores booleanos, `SegmentedControl.svelte` para opciones cortas y excluyentes, y `Tabs.svelte` para cambiar de panel. Las pestañas seleccionadas usan un relleno distinto. Expón la selección con `aria-pressed`, `aria-selected` o la semántica nativa del componente. Los controles expandibles exponen `aria-expanded`.

## Campos de entrada y foco

Los campos de texto y los controles secundarios usan el relleno de control. Usa `settings-field` para los campos y áreas de texto de configuración, y el `Select.svelte` compartido para los desplegables de opción única. Los menús de proveedores y modelos usan el mismo popup y los mismos estados de elementos.

Todo control operable con teclado necesita un indicador de foco visible. Un campo compuesto muestra un único indicador alrededor de todo su contenedor. El área de texto del chat y el campo de búsqueda de la configuración no deben dibujar un contorno cuadrado adicional dentro de ese contenedor. Los campos comunes conservan su tratamiento de foco redondeado. Mantén visibles los indicadores de error.

Conserva el comportamiento de teclado nativo de los campos de rango. Usa `rangeProgress` para que la pista rellena siga la escritura, las flechas y los restablecimientos. No reemplaces los manejadores existentes de persistencia o validación al cambiar la presentación.

## Configuración

Usa una sola columna legible con un ancho máximo de 960px. La barra lateral de escritorio ofrece navegación por categorías y búsqueda; los diseños estrechos usan una fila horizontal de categorías. Mantén coherentes los títulos de página, las descripciones y los encabezados de sección.

`SettingsSection.svelte` coloca un encabezado y acciones opcionales encima de un grupo con relleno. Pon las etiquetas y descripciones a la izquierda y los controles a la derecha. Separa las filas relacionadas con espaciado. Las secciones anidadas usan un relleno neutro distinto. Deja que los controles pasen debajo de sus etiquetas en pantallas estrechas.

La configuración de Personaje tiene las vistas Perfil y Estado y actividad. Reutiliza `CompanionStateSummary.svelte` en la página del personaje, el popup de ánimo y el overlay para que las etiquetas, los valores y la visibilidad según el modo se mantengan coherentes.

## Documentación

La estructura de la documentación refleja la configuración: encabezado y barra lateral sobre el relleno de la barra lateral, contenido sobre el lienzo en un panel con radio de 12px, filas de la barra lateral con los estados de las filas de configuración y la receta de campo compartida para la búsqueda. El texto del cuerpo es de 15px con una altura de línea de 1.7, el único lugar por encima de 14px, porque la documentación es lectura larga. Los encabezados son de 28, 20 y 16px con peso 600. Los bloques de código y los avisos son paneles anidados con esquinas de 8px; los avisos añaden una barra de acento de 3px a la izquierda. El código en línea usa el relleno de control con esquinas de 4px. Los tokens de borde son transparentes, así que las filas de tablas y las líneas divisorias se separan con rellenos neutros. La documentación sigue el modo de color compartido, así que cambiar de tema allí también cambia la app y el overlay.

## Chat y overlay

Los mensajes de la ventana de chat tienen globos neutros redondeados y con relleno. Las respuestas del asistente usan el relleno de control; los mensajes del usuario usan el relleno de selección, más fuerte. Mantén el texto de los mensajes seleccionable, el contenido largo ajustado y las acciones de copia accesibles. El indicador de escritura usa el tratamiento del globo del asistente.

El compositor usa un relleno neutro y un único tratamiento de foco exterior. Conserva los borradores y el foco del campo de texto durante las respuestas, los cambios de diseño y al contraer el overlay. Admite la composición por teclado sin enviar antes de tiempo.

Los controles del overlay comparten la paleta y los componentes de la app principal. Mantén los controles fáciles de descubrir para quienes usan el tacto y el teclado. Escape cierra el panel de control actual antes que su panel padre. Devuelve el foco al control que lo abrió. La navegación de la ventana principal debe conservar el overlay si falla una transferencia y mostrar un error accionable.

## Onboarding

Conserva la ilustración de bienvenida, el diseño modal, el espaciado, las tarjetas de avatar y las tarjetas de modo. Mejora la secuencia sin reemplazar ese tratamiento visual.

Presenta una decisión pequeña por paso: bienvenida, avatar, nombre, modo, chat, voz y finalización. Mantén los campos avanzados detrás de secciones desplegables. El chat y la voz son opcionales. Atrás conserva los cambios, y la acción final guarda la finalización antes de salir de la configuración inicial.

## Menús, diálogos y accesibilidad

Usa los componentes existentes de Bits UI para diálogos modales, desplegables, pestañas y popovers. Las capas flotantes usan rellenos neutros casi opacos con desenfoque y sombras moderados. Mantenlas dentro de la ventana y permite que el contenido largo se desplace.

Los diálogos necesitan títulos accesibles, foco de teclado contenido, cierre con Escape y restauración del foco. Al cerrar una foto anidada se vuelve a su tablero de fotos. Los desplegables admiten selección por teclado y devuelven el foco a su disparador.

Respeta el movimiento reducido. Conserva los anuncios de estado, los estados deshabilitados, las áreas táctiles y la retroalimentación de errores. Usa Lucide mediante `Icon.svelte` para los iconos de la interfaz; conserva las marcas y las ilustraciones de autor donde corresponda.

## Revisión

Comprueba ambos temas en anchos de escritorio y móvil. Incluye campos con foco, controles deshabilitados, interruptores activos, pestañas seleccionadas, búsqueda en desplegables, mensajes largos, estados vacíos, diálogos y controles del overlay. Revisa las capturas de pantalla además de las pruebas de interacción.

Las notas de implementación y la cobertura de la revisión están en [docs/design/ui-review.md](docs/design/ui-review.md). Los avisos de licencia de terceros se mantienen por separado en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
