# Revisión de la interfaz de la app

La app ahora comparte rellenos neutros, acciones principales azules, primeros planos blancos sobre los controles azules, tipografía del sistema e iconos de Lucide. `DESIGN.md` define las reglas actuales. Los estilos con alcance de la app también cubren los menús y diálogos que se portan al cuerpo del documento.

La configuración reutiliza filas agrupadas, una barra lateral con búsqueda, campos y desplegables compartidos, y controles adaptables. Perfil del personaje y Estado y actividad son vistas separadas. Un resumen de estado compartido se muestra en la configuración de Personaje, en el popup de ánimo y en el overlay de escritorio.

El onboarding conserva su ilustración original y el diseño de tarjetas, pero separa avatar, identidad, modo, chat y voz en pasos más pequeños. Los servicios opcionales se pueden omitir. Al completar, se guarda de inmediato para que recargar no vuelva a abrir la configuración inicial.

Los diálogos usan foco contenido, cierre con Escape y restauración del foco. Los mensajes del chat tienen globos con relleno, y los campos compuestos muestran un único indicador de foco exterior. Los controles del overlay admiten acceso táctil y por teclado, conservan los borradores del chat al contraerse, sincronizan la apariencia y vuelven a la vista Estado del personaje de la app principal.

Se eliminaron secciones obsoletas del personaje, el archivo duplicado del campo de chat, un componente de raycast del overlay sin uso y su servicio nunca llamado, estado de página sin uso y estilos de controles reemplazados. El raycaster de la escena activa y los controles nativos de ventana siguen en uso.

## Validación

Ejecuta `pnpm check`, `pnpm test`, `pnpm build`, `cargo check --manifest-path src-tauri/Cargo.toml` y `pnpm exec playwright test` antes de enviar cambios a la interfaz compartida.

La suite de navegador cubre Chromium de escritorio y WebKit móvil, incluidas todas las páginas de configuración en ambos temas, la navegación y persistencia del onboarding, el estado del personaje, los desplegables, el foco de los diálogos, la selección y copia de mensajes, los controles de fotos, el comportamiento del overlay con teclado y las actualizaciones de tema entre ventanas. Las capturas de pantalla se guardan en `test-results/`.

La compilación nativa de revisión se probó pasando por el onboarding, el lanzamiento del overlay, los controles de cámara, Escape, el bloqueo de posición, el popup compartido de estadísticas y su regreso a la configuración de Personaje. Se comprobó el permiso nativo de redimensionado en la compilación, y quien mantiene el proyecto completó la comprobación del control de redimensionado.
