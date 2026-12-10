# Auditoría Técnica y Diagnóstico Integral — N3com Torneos

## 1. Estructura Actual del Repositorio y Tecnologías

- **Lenguaje y estándar:** JavaScript moderno (ES Modules `"type": "module"`, sin transpiladores ni dependencias innecesarias de runtime).
- **Entornos de ejecución:**
  - **Web local / Servidor:** Node.js (`server.js`, HTTP estático con lista blanca estricta, CSP, cabeceras de seguridad y API REST para licencias/administración).
  - **Escritorio:** Electron (`electron/main.js`, `electron/preload.cjs`, empaquetado con `electron-builder`).
- **Interfaz visual:** HTML5 semántico (`index.html`, `admin.html`) + CSS3 modular basado en design tokens (`css/tokens.css`, `css/components.css`, `css/layout.css`, `css/main.css`) sin scripts inline (cumpliendo `script-src 'self'`).
- **Persistencia:**
  - Datos de torneos en `localStorage` (`newcom_data`) gestionados de forma centralizada por `js/data/dataManager.js`, con exportación e importación de respaldos JSON.
  - Licencias y administración en SQLite/archivos firmados mediante `services/licenseRepository.js`, `services/licenseService.js` y `services/adminAuth.js`.
- **Pruebas automatizadas:** Suite nativa con `node:test` (`tests/*.test.mjs`, 62 pruebas existentes pasando al 100%).

### Árbol principal del proyecto

```text
N3com/
├── index.html                  # Shell SPA de gestión de torneos
├── admin.html                  # Consola independiente de administración y licencias
├── server.js                   # Servidor HTTP seguro + API de licencias/autenticación
├── electron/                   # Integración de escritorio (main.js, preload.cjs)
├── services/                   # Servicios backend Node (adminAuth, licenseService, SQLite)
├── css/                        # Sistema de diseño visual (tokens, layout, components, main)
├── js/
│   ├── main.js                 # Bootstrap SPA, vistas de Exportaciones y Configuración
│   ├── adminAccess.js          # Flujo de acceso administrador
│   ├── core/                   # Estado, ruteo hash, navegación sidebar, escape XSS, workspace
│   ├── domain/                 # Definiciones canónicas de etapas (tournamentStages.js)
│   ├── data/                   # Persistencia y validaciones de integridad (dataManager.js)
│   ├── engine/                 # Motores deportivos (formatos, round-robin, tablas, llaves, reclasificación)
│   ├── services/               # Logística, programación horaria, PDF/XLSX/CSV, reportes
│   ├── ui/                     # Modales, toasts, confirmaciones e iconografía SVG
│   └── views/                  # Vistas desacopladas por pantalla
└── tests/                      # Pruebas unitarias e integrales (node:test)
```

---

## 2. Arquitectura Actual

El sistema sigue una arquitectura en capas en el cliente:

1. **Presentación (`js/views/*`, `js/ui/*`, `css/*`):** Renderiza pantallas, captura decisiones del organizador y delega toda operación de negocio en motores y servicios.
2. **Coordinación y Logística (`js/services/*`):**
   - `scheduler.js`: Orquesta generación y confirmación de borradores de partidos.
   - `logistics.js`: Asigna bloques horarios y canchas, valida conflictos y construye el fixture general.
   - `fixturePdf.js` / `reportsExport.js`: Generación binaria propia (sin librerías externas) de documentos PDF-1.4, planillas Excel `.xlsx` y `.csv`.
3. **Dominio Deportivo (`js/engine/*`):**
   - `formatRegistry.js` y `competitionEngine.js`: Configuración de formatos por categoría.
   - `roundRobinEngine.js`: Método del círculo (tablas de Berger) para `N` par o impar con byes reales y partidos garantizados.
   - `groupStageEngine.js`, `standingsEngine.js`, `resultsEngine.js`: Fase de grupos, validación de sets de Newcom (al mejor de 3 sets) y tablas de posiciones con desempate olímpico / FEVA / enfrentamiento directo.
   - `reclassificationEngine.js`, `qualificationEngine.js`, `knockoutEngine.js`, `finalStageEngine.js`: Segunda fase de sub-zonas, clasificación y cuadros eliminatorios.
4. **Persistencia (`js/data/dataManager.js`):** Fuente única de verdad sobre `tournaments`, `categories`, `teams`, `zones`, `matches` y `calendar`, con normalización retrocompatible de datos históricos.

---

## 3. Funcionalidades Existentes que Funcionan Correctamente (A Conservar)

1. **Seguridad, licencias y administración (`server.js`, `services/*`, `adminView.js`):** Hash `scrypt`, cookies `HttpOnly; SameSite=Strict`, protección CSRF, licencias firmadas Ed25519 (`NWC2-`) con enmascaramiento visual (`NWC-XXXX-····`).
2. **Gestión base de torneos, categorías, equipos y sorteo de zonas (`DataManager`):** Alta/edición/baja protegida (impide borrar entidades con partidos finalizados), cabezas de serie fijas e inamovibles en sorteos y respaldos completos.
3. **Motor Round-Robin y Eliminación Directa (`roundRobinEngine.js`, `knockoutEngine.js`):** Generación determinista sin partidos ficticios ni equipos fantasma para cantidades pares e impares.
4. **Carga de resultados set por set y cálculo de posiciones (`resultsEngine.js`, `standingsEngine.js`):** Validación reglamentaria de sets, propagación automática de ganadores y perdedores (`sourceMatchIds` / `sourceLoserMatchIds`), podio y columnas completas (`PJ, PG, PP, SF, SC, PF, PC, DIF, PTS`).
5. **Base de reclasificación Águilas Doradas (`reclassificationEngine.js`):** Esquemas `campeonato_estimulo_4z` (+50), `triangulares_3z` (+60) y cruces de definición (`Semis`, `Final`, `3.º/4.º`, `5.º/6.º`, `7.º/8.º`).
6. **Exportaciones binarias existentes (`fixturePdf.js`, `reportsExport.js`):** Contratos PDF 1.4 WinAnsi, Excel `.xlsx` multi-hoja y `.csv`.

---

## 4. Problemas, Limitaciones y Duplicaciones Detectadas

### 4.1. Motor de competencia y adaptación automática a cualquier cantidad `N` de equipos
- **Falta de propuesta automática de distribución de zonas:** El organizador debe calcular y crear manualmente cuántas zonas usar. No existe un motor (`ZoneDistributionEngine`) que, ante `5, 6, 7, 8, 9, 10, 12, 13, 14, 16, 18, 20…` equipos reales, proponga la distribución óptima de zonas (diferencia máxima `<= 1` equipo entre zonas), calcule los partidos por equipo en cada fase y permita revisarla y aplicarla con confirmación del organizador.
- **Cruces interzonales rígidos o manuales:** `js/services/specialCrosses.js` está acoplado literalmente al nombre `"+50 Mixto"` y a zonas llamadas `"C"` y `"D"`. Aunque `ReclassificationEngine.createInterzonalMatch` ya soporta interzonales genéricos, falta el **generador automático de propuesta de interzonales** para igualar partidos siempre que existan zonas de distinto tamaño (ej.: `14 equipos → 4, 4, 3, 3` con 3 cruces `C ↔ D`; `7 equipos en 2 zonas → 4, 3`; `13 equipos → 4, 3, 3, 3` o `5, 4, 4`).
- **Bug de equipo huérfano en reclasificación por puestos (`triangulares_3z`) con zonas desiguales:** En `js/engine/reclassificationEngine.js` (línea 141), `if (tierTeams.length >= 2)` descarta a un equipo si es el único en el último puesto de una zona más grande (por ejemplo, `16 equipos` en 3 zonas `6, 5, 5`: existe un único `6.º de Zona A`). Ese equipo quedaría omitido de la segunda fase en lugar de integrarse limpiamente a la última sub-zona estímulo (`Zona 5` de 4 equipos por puestos `13.º al 16.º`).
- **Adaptación de `campeonato_estimulo_4z` para `N != 14`:** Si una categoría elige el modelo `+50` con `6, 7, 9, 10, 11, 12, 13, 15, 16` equipos, el planificador debe adaptar automáticamente la cantidad de zonas iniciales y el tamaño de `Z1`, `Z2` y `Z3 Estímulo` (evitando jamás dejar una sub-zona estímulo de 1 solo equipo).

### 4.2. Segunda fase (Sub-zonas) en Planificación, Posiciones y Eliminatorias
- `js/domain/tournamentStages.js` no incluye explícitamente `ZONA_FINAL` (`Segunda fase · Sub-zonas / Triangulares`) como etapa seleccionable en la planificación diaria, lo que impide asignar Viernes a `Fase de zonas`, Sábado a `Segunda fase (Sub-zonas)` y Domingo a `Semifinales y Finales` de manera independiente.
- `js/views/standingsView.js` no renderiza las tablas de `standingsData.subZones` (`Zona 1 Campeonato`, `Zona 2 Campeonato`, `Zona 3 Estímulo`, `Triangulares Z3–Z6`).
- `js/views/playoffsView.js` no muestra las tarjetas y tablas de `Sub-zonas` ni distingue visualmente los cruces de reclasificación (`5.º y 6.º Puesto`, `7.º y 8.º Puesto`) respecto de la `Gran Final`, ni guía el avance en 2 pasos (`1. Generar 2.ª Fase de Sub-zonas` → `2. Generar Semifinales y Cruces de Puestos`).

### 4.3. Configuración de Días y Categorías
- `js/views/planningView.js` solo muestra una categoría por vez. Falta una **matriz integral de Días y Categorías** donde el organizador vea cada día del torneo (Viernes, Sábado, Domingo u otros días configurados), active o desactive qué categorías juegan cada día y defina qué fases disputa cada categoría en esa jornada, respetándose estrictamente en el generador de fixtures.

### 4.4. Motor inteligente de fixture y descansos
- **Asignación codiciosa sin reordenamiento/backtracking:** `LogisticsService.programTournament` asigna partidos en una única pasada (`assignEarliestValid`). Cuando el orden inicial lleva a un callejón sin salida por la regla de no jugar dos partidos consecutivos, falla en vez de reordenar o intercambiar encuentros pendientes para encontrar una combinación válida sin eliminar partidos.
- **Bug en diagnóstico de fallos (`explainFailure`):** En `js/services/logistics.js`, `labels.consecutive` está declarado pero `counts` no inicializa ni incrementa `consecutive`, ocultando la causa real cuando un partido no puede ubicarse por descanso consecutivo.
- **Prioridad y mezcla equilibrada de categorías:** Falta permitir configurar prioridad opcional por categoría y asegurar el intercalado proporcional incluso cuando las categorías tienen cantidades muy distintas de partidos en el día, manteniendo numeración correlativa clara y prohibición global de partidos consecutivos del mismo equipo (tanto entre bloques horarios adyacentes como en secuencia de cancha única).

### 4.5. Distribución automática de canchas
- El usuario ya no necesita cargar cupos manuales por cancha, pero falta:
  - Permitir habilitar/deshabilitar una cancha (`active: true/false`) cuando deja de estar disponible y reorganizar automáticamente los encuentros pendientes en 1 clic.
  - Mostrar un panel claro de **balance automático de carga por cancha** (ej.: `23 partidos en 4 canchas → 6, 6, 6, 5`) e integrarlo con un motor dedicado (`courtDistributionEngine.js`).

### 4.6. Módulo de impresión y exportación A4 con vista previa
- `fixturePdf.js` agrupa páginas únicamente por cancha y comprime todos los partidos de una jornada/cancha en una sola página reduciendo la tipografía.
- Falta un módulo integrado (`printService.js`) con **Vista Previa A4 en pantalla** antes de imprimir o descargar PDF, paginación multipágina A4 que jamás corte filas entre páginas, horario visible cuando está configurado, y los 5 modos solicitados:
  1. Fixture completo,
  2. Por día,
  3. Por cancha,
  4. Por categoría,
  5. Por zona (+ exportación PDF A4).

### 4.7. Validación asistida y mensajes comprensibles
- Varias acciones en `scheduleView.js`, `planningView.js`, `playoffsView.js` y `calendarView.js` disparan `window.alert()` nativos con mensajes secos. Deben reemplazarse por un **Asistente de Validación y Conflictos** con lenguaje claro para organizadores y propuestas concretas de solución.

---

## 5. Propuesta de Nueva Arquitectura Modular

Se conserva el stack actual (ES Modules puros, Node.js, Electron, `localStorage` compatible) separando estrictamente las responsabilidades en módulos independientes:

| Componente | Módulos responsables | Responsabilidad |
| :--- | :--- | :--- |
| **Gestión de torneos, equipos y categorías** | `js/data/dataManager.js`, `js/views/tournamentsView.js`, `js/views/teamsView.js` | CRUD validado, preservación de integridad y compatibilidad de almacenamiento. |
| **Motor de zonas** | `js/engine/zoneDistributionEngine.js` *(nuevo)*, `js/views/zonesView.js` | Cálculo adaptativo de zonas equilibradas para cualquier `N`, propuesta automática de interzonales para zonas desiguales y sorteo con cabezas de serie. |
| **Motor de competencia** | `js/engine/competitionEngine.js`, `js/engine/formatRegistry.js`, `js/engine/reclassificationEngine.js`, `js/engine/roundRobinEngine.js`, `js/engine/knockoutEngine.js` | Modelos de referencia (+50, +60, +68 y formatos clásicos) adaptables dinámicamente a cualquier `N`, previsualización de propuesta antes de aplicar y avance entre fases. |
| **Motor de descansos** | `js/engine/restEngine.js` *(nuevo)* | Verificación global inter-categoría e inter-cancha de no simultaneidad, prohibición estricta de partidos consecutivos del mismo equipo y balance de descansos. |
| **Motor de canchas** | `js/engine/courtDistributionEngine.js` *(nuevo)* | Detección de canchas activas, reparto equilibrado automático (`⌊M/C⌋` y `⌈M/C⌉`, ej. `23 / 4 → 6, 6, 6, 5`) y reasignación ante baja de cancha. |
| **Motor inteligente de fixture** | `js/engine/intelligentFixtureEngine.js` *(nuevo)* + `js/services/logistics.js` | Intercalado automático de categorías habilitadas por día, preferencias de prioridad, solver con reordenamiento/intercambio sin pérdida ni duplicación de partidos y numeración correlativa. |
| **Asistente de validación** | `js/engine/conflictAssistantEngine.js` *(nuevo)* + `js/engine/validationEngine.js` | Diagnóstico previo en español claro y sugerencias accionables ante conflictos de capacidad o descanso. |
| **Motor de impresión A4** | `js/services/printService.js` *(nuevo)* + `js/services/fixturePdf.js` | Vista previa A4 interactiva, impresión directa A4 sin cortes de fila y exportación PDF paginada (completo, por día, por cancha, por categoría y por zona). |
| **Interfaz visual** | `js/views/*`, `js/main.js`, `css/*` | Experiencia visual moderna, coherente, accesible y responsiva. |

---

## 6. Clasificación de Archivos

### Archivos que deben conservarse sin cambios destructivos
- `server.js`, `electron/main.js`, `electron/preload.cjs`, `services/adminAuth.js`, `services/licenseService.js`, `services/licenseRepository.js` (seguridad, CSP y licencias).
- `js/engine/resultsEngine.js`, `js/engine/roundRobinEngine.js`, `js/engine/knockoutEngine.js`, `js/engine/finalStageEngine.js` (motores matemáticos probados).
- `js/views/adminView.js`, `js/adminAccess.js`, `admin.html` (administración de clientes y licencias).
- `tests/*.test.mjs` existentes (contratos de regresión obligatorios).

### Archivos nuevos a incorporar
- `docs/AUDITORIA_DIAGNOSTICO.md` (este diagnóstico).
- `js/engine/zoneDistributionEngine.js` (distribución adaptativa de zonas e interzonales para cualquier `N`).
- `js/engine/restEngine.js` (reglas globales de descanso y no consecutividad).
- `js/engine/courtDistributionEngine.js` (reparto equilibrado automático de canchas y disponibilidad).
- `js/engine/intelligentFixtureEngine.js` (intercalado de categorías + solver con reordenamiento y backtracking).
- `js/engine/conflictAssistantEngine.js` (diagnóstico humano y alternativas de solución).
- `js/services/printService.js` (planillas A4 multipágina, exportación PDF por modo y modal de vista previa A4).
- `tests/etapa10-competencia-fixture-integral.test.mjs` (suite exhaustiva de las pruebas obligatorias de Etapa 10).

### Archivos existentes a evolucionar
- `js/domain/tournamentStages.js` y `js/data/dataManager.js` (soporte de etapa `ZONA_FINAL` / `SUBZONAS` en planificación diaria, matriz de días/categorías, disponibilidad `active` por cancha y prioridad de categoría, manteniendo 100% de compatibilidad con `newcom_data`).
- `js/engine/formatRegistry.js`, `js/engine/reclassificationEngine.js`, `js/engine/standingsEngine.js`, `js/engine/competitionEngine.js`, `js/engine/validationEngine.js`, `js/engine/index.js`.
- `js/services/logistics.js`, `js/services/fixturePdf.js`.
- `js/views/formatConfigurator.js`, `js/views/zonesView.js`, `js/views/planningView.js`, `js/views/scheduleView.js`, `js/views/playoffsView.js`, `js/views/standingsView.js`, `js/views/tournamentHomeView.js`, `js/main.js`, `css/components.css`, `css/main.css`.
