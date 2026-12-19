# Contribuir a Modora

¡Gracias por tu interés en contribuir a Modora! Modora es una **app de escritorio para Linux**. Este documento explica cómo preparar el entorno, cómo se trabaja en el proyecto y qué hace que un PR se revise rápido.

## Primeros pasos

### Requisitos previos

- Linux, con **CachyOS** como distribución principal (otras distribuciones de Linux son compatibles cuando no requieren esfuerzo adicional)
- Node.js 22 o superior
- pnpm
- [Toolchain de Rust](https://rustup.rs/) y las dependencias de sistema de Tauri para Linux (WebKitGTK y GTK)

### Configuración del entorno de desarrollo

1. El código fuente de Modora está en el [repositorio de Modora](https://github.com/Jajanoce/modora), que por ahora es privado (solo accesible para personas con acceso). Si tienes acceso, haz un fork y clona tu fork.
2. Instala las dependencias:
   ```bash
   pnpm install
   ```
3. Inicia la app de escritorio en modo desarrollo:
   ```bash
   pnpm tauri dev
   ```

Prueba siempre tus cambios en la app de escritorio de Linux, no solo en el servidor de desarrollo del frontend.

## Ramas y merges

- El desarrollo ocurre en **ramas de funcionalidad creadas a partir de `core/develop`** (`feat/...`, `fix/...`, `docs/...`).
- Los PR deben ser pequeños y enfocados, y apuntar a `core/develop`.
- Antes de integrar un cambio se verifican `pnpm check` (0 errores y 0 advertencias), `pnpm test` y, si toca Rust o el Mod Host, `cargo test --lib --offline --locked` en `src-tauri/`.
- Los merges conservan el historial: se hacen con `--no-ff`, sin squash, rebase ni amend sobre ramas compartidas.
- Solo `core/stable` se publica en `main`. `main` refleja la versión estable y no recibe PR directos.

## Qué se revisa rápido

Una lista corta, aprendida de PR reales. Seguirla es la diferencia entre una ronda de revisión y tres.

**Una sola cosa por PR.** A un PR que junta una funcionalidad, un refactor y un cambio de configuración se le pedirá que se divida. Los PR pequeños y enfocados se revisan rápido; cada parte avanza a su propio ritmo.

**Pruebas para la lógica pura.** El motor y los módulos auxiliares son deliberadamente puros y fáciles de probar, y CI ejecuta la suite completa en cada PR. Si añades o cambias una función pura (cualquier cosa en `src/lib/engine/`, construcción de prompts, análisis, presupuestos, recorte, deduplicación), añade pruebas en el mismo PR. Patrón: `*.test.ts` junto al módulo, runner `node:test`, y las importaciones relativas necesitan la extensión `.ts` para ejecutarse con `node --test`. Aquí los casos límite son de primera clase: entradas vacías, valores en los límites y rarezas del reloj son exactamente lo que cubren las suites existentes.

**Las restricciones viven en el pipeline, no en la interfaz.** Ocultar un control para algunos proveedores no limita el alcance de la funcionalidad. Si un ajuste solo debe aplicarse a ciertos proveedores, hazlo cumplir donde se consume el valor (el pipeline de chat), no solo donde se muestra la casilla. Un interruptor oculto que igual se ejecuta es un bug.

**No cambies los valores por defecto a espaldas de los usuarios existentes.** Si tu cambio altera lo que ocurre para quienes nunca tocan tu nuevo ajuste (composición del prompt, parámetros de las peticiones, recorte), indícalo explícitamente en la descripción del PR o, mejor aún, deja el comportamiento anterior como valor por defecto.

**Nada de configuración personal de tu fork en el repositorio.** Las reglas personales de ignorar archivos, los archivos de editores y herramientas y el mantenimiento de tu fork van en tu fork (o en `.git/info/exclude`), no en el `.gitignore` del repositorio.

**Ambas superficies de proveedores, o ninguna.** La configuración de proveedores se muestra actualmente en dos lugares: el onboarding (`ServicesStep`) y la configuración (`LlmSettings`, `TtsSettings`, `SttSettings`). Mientras no compartan componentes, un cambio en la interfaz de proveedores debe mantener ambas coherentes. Indícalo en el PR si deliberadamente cambiaste solo una.

**Sigue el estilo del código que te rodea.** TypeScript en todas partes, runes de Svelte 5 (`$state`, `$derived`, `$effect`), tokens de diseño en lugar de colores fijos (`var(--accent)`, no hexadecimales) y comentarios mínimos que expliquen el porqué, no el qué.

Antes de hacer push:

```bash
pnpm check   # svelte-check, debe dar 0 errores y 0 advertencias
pnpm test    # suite unitaria completa, debe pasar en verde
cd src-tauri && cargo test --lib --offline --locked   # si tu cambio toca Rust o el Mod Host
```

Una comprobación en rojo significa que no habrá revisión hasta que esté en verde. Indica en la descripción del PR cómo probaste tus cambios en la app de escritorio.

**Actualiza Tauri de JS y de Rust a la vez.** Los paquetes `@tauri-apps/*` de `package.json` y los crates `tauri*` de `src-tauri/Cargo.toml` deben mantenerse en las mismas versiones menores, así que actualiza las dependencias de npm y de cargo juntas.

## Añadir la integración de un proveedor

Los proveedores de LLM, TTS y STT siguen un patrón establecido. Si vas a añadir o ampliar uno:

- Las URL base por defecto viven en un solo lugar: `src/lib/services/providers/provider-defaults.ts`. Nunca dupliques una URL en un componente.
- Los servidores locales necesitan normalización de la URL base, como las integraciones existentes de Ollama y TTS local. Lee primero una de ellas y replícala.
- Los proveedores en la nube y locales se llaman directamente desde la app de escritorio. Asegúrate de que tu cambio funcione en la app de escritorio de Linux, incluidas las cabeceras de autenticación cuando no hay clave de API.
- Los proveedores fijos en la nube siempre usan su endpoint oficial. Las URL base proporcionadas por el usuario son solo para proveedores locales y personalizados.

## Añadir cadenas de texto (traducciones)

Modora usa [Paraglide JS](https://paraglidejs.com) para las traducciones.

- Los mensajes viven en `messages/{locale}.json`. `messages/en.json` es la fuente de verdad: cada clave nueva va ahí, y una clave que falte en ese archivo hace fallar `pnpm check`.
- Los demás idiomas pueden ir por detrás. Una clave que falta en un archivo que no es el inglés recurre al inglés, así que un PR de funcionalidad solo necesita `en.json`. Las traducciones pueden llegar en el mismo PR o en uno posterior.
- Los borradores traducidos automáticamente sirven como punto de partida, pero un hablante nativo debería revisar un idioma antes de publicarlo.
- Todo lo que se envía al modelo (prompt de sistema, encuadre, descripciones de herramientas) se mantiene en inglés independientemente del idioma de la interfaz, para que el comportamiento del prompt no cambie con el idioma.
- Úsalos en los componentes como `m.key_name()` desde `$lib/paraglide/messages`, con parámetros con nombre como `m.mod_host_screen_delete_prompt({ label })`.
- El código de `src/lib/paraglide/` se genera y git lo ignora. `pnpm check` y `pnpm build` lo regeneran. Ejecuta `pnpm check` después de modificar los mensajes.

## Decisiones de alcance y contenido

Algunos cambios son decisiones de producto, no de código: cualquier cosa que cambie lo que Modora incluye en sus prompts, cómo se posiciona el proyecto o qué transmite la app. Abre un issue para discutirlo antes de escribir código; ahorra tiempo a todos.

Una decisión permanente, para que nadie tenga que redescubrirla: **el núcleo de Modora no incluye preámbulos de contenido ni textos para anular filtros.** La personalidad y el encuadre del prompt de sistema (Configuración > Personaje) son totalmente editables por el usuario, en su máquina y con sus propias palabras, y ahí es donde corresponden el tono y los límites de contenido. A los PR que incorporen textos de preámbulo a la app se les pedirá convertirlos en documentación.

## Qué esperar de la revisión

- Las revisiones comprueban primero la corrección (incluidos los casos límite y los efectos entre archivos) y después el alcance, la duplicación y la coherencia. Espera comentarios concretos y accionables; espera que te pidan pruebas.
- Las funcionalidades importantes deben actualizar la documentación en el mismo PR, empezando por `README.md`.
- Problemas de seguridad: repórtalos de forma privada según [SECURITY.md](SECURITY.md), no en un issue público.

## Cómo contribuir

### Reportar bugs

Si encuentras un bug, crea un issue con:

- Un título claro y descriptivo
- Pasos para reproducir el problema
- Comportamiento esperado frente al real
- Tu entorno (distribución de Linux y versión, versión de Node, versión de la app)
- Capturas de pantalla si corresponde

### Sugerir funcionalidades

¡Las solicitudes de funcionalidades son bienvenidas! Crea un issue con:

- Una descripción clara de la funcionalidad
- El problema que resuelve o el caso de uso que aborda
- Cualquier idea de implementación que tengas

### Pull requests

1. Crea una rama a partir de `core/develop`: `feat/nombre-de-tu-funcionalidad`, `fix/descripcion` o `docs/descripcion`
2. Haz tus cambios siguiendo las secciones anteriores
3. Ejecuta `pnpm check` y `pnpm test` (y `cargo test --lib --offline --locked` en `src-tauri/` si tocas Rust o el Mod Host)
4. Usa el estilo de commits convencionales (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`)
5. Haz push a tu fork y abre el PR hacia `core/develop` con una descripción de qué cambió y cómo lo probaste

## Estructura del proyecto

```
src/
├── lib/
│   ├── ai/            # Análisis de respuestas del LLM y construcción de prompts
│   ├── components/    # Componentes reutilizables de Svelte (incluye mod-host/)
│   ├── config/        # Configuración de la app
│   ├── data/          # Definiciones de eventos y datos estáticos
│   ├── db/            # Base de datos IndexedDB (Dexie)
│   ├── engine/        # Motor de la compañera: estado, memoria, eventos (puro + probado)
│   ├── services/      # Servicios de LLM, TTS, STT y almacenamiento
│   ├── stores/        # Stores con runes de Svelte 5
│   ├── styles/        # CSS compartido
│   ├── types/         # Definiciones de tipos de TypeScript
│   └── utils/         # Funciones de utilidad
└── routes/
    ├── app/           # Aplicación principal
    └── overlay/       # Ventana overlay de escritorio
src-tauri/              # App de escritorio Tauri (Rust)
└── src/mod_host/       # Mod Host: gestor y runtime de mods de escritorio
```

## Versiones publicadas

Modora se publica solo para Linux. Cuando se publique una versión, los instaladores serán para Linux:

- **Linux**: `.AppImage`, `.deb` y `.rpm`

Todavía no hay compilaciones de escritorio publicadas. Mientras tanto, puedes compilar la app desde el código fuente con `pnpm tauri build`.

## ¿Preguntas?

Si tienes preguntas sobre cómo contribuir, no dudes en abrir un issue para conversar.

## Licencia

Al contribuir a Modora, aceptas que tus contribuciones tengan licencia AGPL-3.0-or-later y confirmas que tienes derecho a enviar ese trabajo. Conservas los derechos de autor de tu contribución.
