# Laboratorio de Skill para Kun

Extensión de [Kun](https://github.com/KunAgent/Kun) que conecta el agente con el
**Laboratorio** de un CDE CMPROYECTOS-BIM. El agente de Kun puede listar y
ejecutar los flujos de un proyecto del Laboratorio, y el resultado vuelve a la
misma conversación.

Sirve para cualquier CDE: cada usuario escribe la **URL de la API** y el
**token** de su propio CDE en los Ajustes de Kun.

- Instalar: descarga [`laboratorio-skill.kunx`](https://github.com/CMEDUCATIVA/laboratorio_kun/releases/latest/download/laboratorio-skill.kunx)
  (última versión) y ábrelo desde Kun (Extensions → Instalar desde archivo).
- Índice para Kun (Custom HTTPS Index):
  `https://raw.githubusercontent.com/CMEDUCATIVA/laboratorio_kun/main/index.json`

## Puesta en marcha

1. En el CDE, abre el Laboratorio del proyecto y entra en **API** (pie del menú,
   debajo de «Ajustes»). Hace falta el permiso «Usar la API del Laboratorio»
   (los administradores del proyecto lo tienen siempre).
2. Copia la **URL base** (`https://<tu-cde>/projects/<proyecto>/laboratorio/api`)
   y genera un **token**.
3. En Kun: Ajustes (File → Settings) → Extensions → **Laboratorio de Skill**.
   Escribe «URL de la API del CDE» y «Token del CDE».
4. Abre el panel lateral «Laboratorio de Skill»: debe decir «Conectado» y
   enseñar los flujos del proyecto.

Vale pegar cualquier dirección del Laboratorio de ese proyecto (la página API,
la de un flujo…): la extensión la reduce a la base de la API. Tiene que ser
`https://` (solo se admite `http://` hacia el propio equipo).

### Tiempo real: los nodos Kun del Laboratorio hablan con este Kun

Desde la 0.1.22, con la URL y el token puestos, la extensión abre un **WebSocket
con el CDE** (Action Cable, `wss://<tu-cde>/cable/kun`) mientras Kun está
abierto. No hace falta nada más: ni túnel, ni red local, ni dar de alta Kun en el
CDE.

- En el Laboratorio, la tarjeta Kun de Conexiones, el botón de Kun y los nodos
  **Kun Agent** y **Kun Hook** muestran «En línea» mientras tu Kun está conectado.
- Los nodos le piden cosas a tu Kun por ese WebSocket: listas de conversaciones y
  modelos, mandar un mensaje, esperar la respuesta… La extensión las hace en el
  Kun de este equipo y devuelve la respuesta.
- La conexión sale siempre de tu PC: el CDE nunca entra en él. La URL y el token
  de Kun **no salen de este equipo**.
- Si hay varias personas con Kun conectado en el mismo proyecto, la respuesta va
  al Kun que lanzó el flujo. Si el flujo se lanzó desde el CDE, va al último Kun
  que se conectó.
- El panel dice «Conectado · v… · tiempo real» cuando el WebSocket está abierto.
  Si se corta, la extensión vuelve a conectar sola.
- **Sin consultas periódicas (0.1.23):** con el tiempo real, el CDE avisa por el
  WebSocket cuando un trabajo cambia de estado y el panel se actualiza en ese
  momento. La consulta al CDE queda solo de respaldo, cada 5 minutos (sin tiempo
  real sigue cada 30 s, o cada 4 s con un flujo en marcha).
- **Esperar a Kun sin preguntar cada 2 s:** cuando Kun Agent espera la respuesta,
  la extensión mira la conversación en el Kun local cada segundo (sin salir del
  equipo) y solo contesta al CDE cuando algo cambia (`VIGILAR`).

## Qué añade a Kun

**Herramientas para el agente**

| Herramienta | Qué hace |
| --- | --- |
| `listar-flujos` | Lista los flujos del proyecto (id, nombre, descripción). |
| `ejecutar-flujo` | Lanza un flujo con un mensaje. Espera unos segundos: si termina, devuelve el resultado; si no, deja el trabajo en marcha. |
| `consultar-trabajo` | Estado y resultado de un trabajo. |
| `detener-trabajo` | Detiene un trabajo en marcha. |

**Panel lateral «Laboratorio de Skill»**: estado de la conexión, flujos con
botón para ejecutarlos y trabajos recientes con su resultado. El historial
guarda los 30 últimos y se puede limpiar (solo el del panel; el CDE no se toca).

**Ajustes → Extensions**

| Bloque | Ajuste | Para qué |
| --- | --- | --- |
| Kun | URL de Kun para el laboratorio | Se rellena sola con la de este Kun. La usa el tiempo real para hacer en este Kun lo que piden los nodos. Si la cambias a mano, se respeta; vaciarla la vuelve a rellenar. |
| Kun | Token de Kun | Igual que la URL. |
| Laboratorio de Skill | URL de la API del CDE | La de la página «API» del Laboratorio. Sin valor por defecto. |
| Laboratorio de Skill | Token del CDE | Generado en esa misma página. |
| Laboratorio de Skill | Segundos de espera | 5-50. |
| Laboratorio de Skill | Solo flujos publicados | Mostrar al agente solo los flujos publicados como herramienta. |

El token del CDE y el de Kun se ven y se guardan en claro en Ajustes de Kun
(Kun no muestra ajustes cuyo nombre parezca una credencial, por eso sus nombres
internos son `acceso` y `kunAcceso`).

## Cómo vuelve el resultado a la conversación

Las herramientas de extensión de Kun tienen un límite de 60 segundos, y un flujo
puede tardar más. Por eso `ejecutar-flujo`:

1. lanza el flujo en segundo plano (`POST /flujos/{id}/trabajos`) y le pasa la
   conversación de Kun como `session_id`;
2. espera como mucho los segundos configurados (`GET /trabajos/{id}`);
3. si terminó, devuelve el resultado; si no, devuelve «en marcha» y el id del
   trabajo, y el agente termina su turno sin vigilarlo.

Si el flujo acaba en **Kun Agent**, ese nodo publica el resultado en la misma
conversación. Sin él, el agente puede preguntar con `consultar-trabajo`.

## API del CDE que usa

Todas bajo la URL base y con el token en HTTP Basic (usuario `apikey`):

| Llamada | Para qué |
| --- | --- |
| `GET /estado` | Probar la conexión: usuario, proyecto y si el motor responde. |
| `GET /proyectos` | Nombres de las carpetas del proyecto. |
| `GET /flujos` · `GET /flujos/{id}` | Catálogo y nodos Kun Hook del flujo. |
| `POST /flujos/{id}/trabajos` | Lanzar en segundo plano. |
| `GET /trabajos/{id}` · `POST /trabajos/{id}/detener` | Consultar y detener. |
| `wss://<cde>/cable/kun?proyecto=<p>` | Tiempo real (Action Cable): canal `LaboratorioKunChannel`. El token va en `Authorization` y en el subprotocolo `cde-token.<token>`. |

La referencia completa está en la página «API» del Laboratorio y en
`/api/docs` del CDE (sección «Laboratorio (CDE)»).

## Seguridad

- La conexión con el CDE va por el `fetch` de Node del código de la extensión
  (`src/host/servidor/red-node.ts`), porque la red gestionada por Kun solo deja
  salir a hosts fijados en el manifiesto y cada cliente tiene su propio CDE.
  Reglas propias: solo `https://` (`http://` solo hacia este equipo), sin
  redirecciones y sin usuario ni contraseña en la URL.
- La extensión no pide permisos de red de Kun (`network:`): no los usa.
- Por el tiempo real solo se atienden las rutas de Kun que usan los nodos
  (`src/host/puente/puente.ts`, `RUTAS`): leer conversaciones y modelos, crear una
  conversación, mandar un mensaje y cortar o guiar un turno. Cualquier otra se
  rechaza con 403 sin llegar a Kun.
- Los tokens nunca se muestran en el panel, en los resultados ni en los errores.
- El panel no tiene acceso a la red: todo pasa por el código Node.

## Estructura

```
src/
  compartido/contrato.ts     tipos y comandos comunes al host y al panel
  host/
    extension.ts             raíz de composición (activate)
    laboratorio.ts           servicio de aplicación que usan herramientas y panel
    configuracion/           Ajustes de Kun (único sitio de los datos)
    conexion/                URL y token de Kun; probar la conexión con el CDE
    kun/                     el Kun de este equipo (runtime.json)
    puente/                  tiempo real con el CDE (WebSocket de Action Cable)
    servidor/                cliente de la API del CDE y transporte de Node
    flujos/                  catálogo y resolución de flujos por id o nombre
    trabajos/                lanzar, esperar, consultar, detener e historial
    herramientas/            declaraciones y manejadores de las herramientas
    panel/                   comandos que invoca el panel
  webview/                   panel lateral (HTML, CSS y TypeScript sin framework)
  pruebas/                   pruebas con un CDE simulado
scripts/empaquetar.mjs       genera el .kunx (mismo formato que `kun extension pack`)
vendor/kun-extension-api/    copia local de @kun/extension-api (no está en npm)
```

## Desarrollo

Node 20 o superior.

```bash
# una vez: compilar la copia local de la API de extensiones
npm --prefix vendor/kun-extension-api ci
npm --prefix vendor/kun-extension-api run build

npm install
npm run typecheck
npm test
npm run pack      # deja en dist-paquete/ el .kunx con versión y laboratorio-skill.kunx
```

`scripts/empaquetar.mjs` reproduce el formato de `kun extension pack` (ZIP con
fechas fijas y `kun-extension.integrity.json` con el sha256 de cada fichero),
que pide Node 22.19 y dependencias nativas.

## Licencia

- Código de este repositorio: MIT, © 2026 CMEDUCATIVA (ver `LICENSE`).
- `vendor/kun-extension-api`, incluida en parte en el paquete: **PolyForm
  Noncommercial 1.0.0**, © 2026 xingyu. Solo para uso no comercial (la docencia
  y la investigación están permitidas). Ver `THIRD_PARTY_NOTICES.md`.
