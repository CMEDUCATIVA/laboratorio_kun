import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { ConfigurationApi, JsonValue, NetworkRequest, NetworkResponse, ScopedStorageApi, ToolInvocationContext } from '@kun/extension-api'
import { motivoVisible, recortar, sePuedeBorrar, TANDA } from '../compartido/contrato.js'
import { FuenteAjustes, normalizarEspera, normalizarServidor } from '../host/configuracion/ajustes.js'
import { detenerTrabajo, HERRAMIENTAS } from '../host/herramientas/declaraciones.js'
import { crearManejadores, limiteDeEspera } from '../host/herramientas/manejadores.js'
import { Laboratorio } from '../host/laboratorio.js'
import { crearComandos } from '../host/panel/comandos.js'
import { detalleDeError, motivoDeFallo } from '../host/servidor/cliente.js'
import { interpretarCuerpo, interpretarError } from '../host/trabajos/interpretar.js'
import { RegistroTrabajos } from '../host/trabajos/registro.js'

// ---------- dobles de prueba ----------

function almacen(): ScopedStorageApi {
  const datos = new Map<string, JsonValue>()
  return {
    async get(clave) { return datos.get(clave) as never },
    async set(clave, valor) { datos.set(clave, JSON.parse(JSON.stringify(valor))) },
    async delete(clave) { return datos.delete(clave) },
    async keys() { return [...datos.keys()] }
  }
}

function configuracion(valores: Record<string, JsonValue> = {}): ConfigurationApi {
  return {
    onDidChange: () => ({ dispose() {} }),
    async get(_seccion, clave) { return valores[clave] as never },
    async update(_seccion, clave, valor) { valores[clave] = valor },
    async keys() { return Object.keys(valores) }
  }
}

const CLAVE_SECRETA = 'sk-super-secreta-123'

type Llamada = { metodo: string; url: string; cuerpo?: unknown; cabeceras: Record<string, string> }

/** URL de la API del Laboratorio en un CDE de prueba. */
const SERVIDOR = 'https://cde.ejemplo.com/projects/demo/laboratorio/api'
const BASE = new URL(SERVIDOR).pathname

/** Servidor de flujos simulado. `pasos` = consultas hasta terminar. */
function servidorFalso(opciones: { pasos?: number; caido?: boolean; rechazar?: boolean } = {}) {
  const llamadas: Llamada[] = []
  const consultas = new Map<string, number>()
  const responder = (status: number, cuerpo: unknown): NetworkResponse => ({
    status, headers: {}, body: JSON.stringify(cuerpo), bodyEncoding: 'utf8', truncated: false
  })
  const red = {
    async fetch(peticion: NetworkRequest): Promise<NetworkResponse> {
      const url = new URL(peticion.url)
      llamadas.push({
        metodo: peticion.method ?? 'GET',
        url: url.pathname.slice(BASE.length) + url.search,
        cuerpo: peticion.body ? JSON.parse(peticion.body) : undefined,
        cabeceras: peticion.headers ?? {}
      })
      if (opciones.caido) throw new Error('connect ECONNREFUSED cde.ejemplo.com:443')
      if (opciones.rechazar) return responder(401, { codigo: 'sin_token', mensaje: `token ${CLAVE_SECRETA} no válido` })
      const ruta = url.pathname.slice(BASE.length)
      if (ruta === '/estado') return responder(200, { proyecto: 'demo', nombre: 'Demo', usuario: 'ana', nivel: 'editor', motor: true, version: '1.13.5' })
      if (ruta === '/proyectos') return responder(200, [{ id: 'p1', name: 'Proyecto Uno' }])
      if (ruta === '/flujos' && peticion.method !== 'POST') {
        return responder(200, [
          { id: 'f-1', name: 'Resumen', description: 'Resume textos', folder_id: 'p1', mcp_enabled: true },
          { id: 'f-2', name: 'Privado', description: '', folder_id: 'p1', mcp_enabled: false },
          { id: 'f-3', name: 'Doble', folder_id: 'p1', mcp_enabled: true },
          { id: 'f-4', name: 'doble', folder_id: 'p1', mcp_enabled: true },
          { id: 'c-1', name: 'Componente', is_component: true, mcp_enabled: true }
        ])
      }
      if (ruta === '/flujos/f-1') {
        return responder(200, { id: 'f-1', data: { nodes: [
          { id: 'ChatInput-x1', data: { type: 'ChatInput' } },
          { id: 'ext:kun_models_and_agents:KunHook@extra-h1', data: { type: 'KunHook' } }
        ] } })
      }
      if (ruta === '/flujos/f-1/trabajos' && peticion.method === 'POST') {
        return responder(201, { job_id: 'job-1', flow_id: 'f-1', object: 'job', status: 'queued' })
      }
      const parar = /^\/trabajos\/([^/]+)\/detener$/.exec(ruta)
      if (parar && peticion.method === 'POST') {
        // forma real: un trabajo ya acabado no se cambia, y el motor lo dice en «message»
        if (parar[1] === 'acabado') return responder(200, { job_id: 'acabado', message: 'Job acabado already finished (completed).' })
        return responder(200, { job_id: 'job-1', message: 'Job job-1 cancelled successfully.' })
      }
      const consulta = /^\/trabajos\/([^/]+)$/.exec(ruta)
      if (consulta) {
        const id = decodeURIComponent(consulta[1]!)
        // forma real de las rutas v2: el error va en el nivel superior
        if (id === 'no-existe') return responder(404, { error: 'Workflow job not found', code: 'JOB_NOT_FOUND', message: 'no' })
        if (id === 'no-es-uuid') return responder(404, { codigo: 'trabajo_no_existe', mensaje: 'Ese trabajo no existe.' })
        if (id === 'roto') return responder(500, { detail: { code: 'JOB_FAILED', message: 'Job roto has failed execution.', error_detail: { text_key: 'text', data: { sender_name: 'Skill personalizada', text: 'No avanza: conecta a «Contexto» el «Chat Input».' } } } })
        const n = (consultas.get(id) ?? 0) + 1
        consultas.set(id, n)
        if (n < (opciones.pasos ?? 1)) return responder(200, { object: 'job', job_id: id, status: 'in_progress' })
        return responder(200, { object: 'response', status: 'completed', output: { text: 'Hecho: resumen listo', reason: 'single' }, outputs: {} })
      }
      return responder(404, { detail: 'Not Found' })
    }
  }
  return { red, llamadas }
}

function montar(opciones: Parameters<typeof servidorFalso>[0] = {}, ajustes: Record<string, JsonValue> = {}) {
  const servidor = servidorFalso(opciones)
  const global = almacen()
  const fuente = new FuenteAjustes(configuracion({ servidor: SERVIDOR, ...ajustes }), global)
  const laboratorio = new Laboratorio(servidor.red, fuente, new RegistroTrabajos(global))
  return { ...servidor, laboratorio, fuente }
}

function invocacion(extra: Partial<ToolInvocationContext['invocation']> = {}): ToolInvocationContext & { progresos: string[] } {
  const progresos: string[] = []
  return {
    progresos,
    invocation: { invocationId: 'inv-1', toolId: 'ejecutar-flujo', input: {}, threadId: 'thr_abc123', ...extra },
    cancellation: { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
    reportProgress: (p) => { if (p.message) progresos.push(p.message) }
  }
}

// ---------- pruebas ----------

test('las declaraciones coinciden con el manifiesto', () => {
  const manifiesto = JSON.parse(readFileSync(new URL('../../kun-extension.json', import.meta.url), 'utf8'))
  const tools = manifiesto.contributes.tools as unknown[]
  assert.deepEqual(tools, HERRAMIENTAS.map((h) => JSON.parse(JSON.stringify(h))))
  for (const h of HERRAMIENTAS) assert.ok(manifiesto.activationEvents.includes(`onTool:${h.id}`), h.id)
  const textoManifiesto = JSON.stringify(manifiesto).toLowerCase()
  assert.ok(!textoManifiesto.includes('langflow'), 'el manifiesto no debe nombrar el producto del servidor')
})

test('normaliza ajustes', () => {
  assert.equal(normalizarServidor(''), '')
  assert.equal(normalizarServidor('cde.ejemplo.com/projects/demo/laboratorio/api/'), SERVIDOR)
  assert.equal(normalizarServidor(`${SERVIDOR.replace(/\/api$/, '')}/conexion?x=1`), SERVIDOR)
  assert.equal(normalizarServidor('https://cde.ejemplo.com/projects/demo/laboratorio/flow/abc'), SERVIDOR)
  assert.equal(normalizarEspera(500), 50)
  assert.equal(normalizarEspera(1), 5)
  assert.equal(normalizarEspera('x'), 40)
})

test('interpreta respuestas del servidor', () => {
  assert.deepEqual(interpretarCuerpo({ object: 'job', status: 'in_progress' }), { estado: 'en-marcha', texto: '' })
  assert.equal(interpretarCuerpo({ object: 'response', status: 'completed', output: { text: 'hola' } }).texto, 'hola')
  const varias = interpretarCuerpo({
    object: 'response', status: 'completed', output: { text: null, reason: 'multiple' },
    outputs: { a: { display_name: 'Uno', content: 'A', status: 'completed', type: 'message' }, b: { display_name: 'Dos', content: { text: 'B' }, status: 'completed', type: 'data' } }
  })
  assert.match(varias.texto, /## Uno\nA/)
  assert.match(varias.texto, /## Dos\nB/)
  assert.equal(interpretarCuerpo({ object: 'response', status: 'completed', output: {} }).texto, '(El flujo terminó sin devolver texto.)')
  assert.equal(interpretarCuerpo({ object: 'response', status: 'suspended', human_request: { prompt: '¿Sigo?' } }).estado, 'esperando-persona')
  assert.equal(interpretarError(500, 'JOB_FAILED', 'mal')?.estado, 'fallido')
  assert.equal(interpretarError(408, 'X', '')?.estado, 'agotado')
  assert.equal(interpretarError(400, 'X', ''), undefined)
})

test('lee errores en formato v1 y v2', () => {
  assert.deepEqual(detalleDeError('{"detail":{"code":"A","message":"uno"}}'), { codigo: 'A', mensaje: 'uno' })
  assert.deepEqual(detalleDeError('{"error":"x","code":"FLOW_NOT_FOUND","message":"dos"}'), { codigo: 'FLOW_NOT_FOUND', mensaje: 'dos' })
  assert.deepEqual(detalleDeError('{"detail":"Not Found"}'), { mensaje: 'Not Found' })
  assert.deepEqual(detalleDeError('texto plano'), { mensaje: 'texto plano' })
})

test('extrae el motivo real de un trabajo fallido', () => {
  assert.equal(motivoDeFallo('KeyError x'), 'KeyError x')
  assert.equal(motivoDeFallo({ text_key: 'text', data: { sender_name: 'Nodo', text: 'se paró' } }), '«Nodo»: se paró')
  assert.equal(motivoDeFallo(null), '')
})

test('encuentra los nodos Kun Hook de un flujo', async () => {
  const { nodosKunHook } = await import('../host/flujos/catalogo.js')
  assert.deepEqual(nodosKunHook({ data: { nodes: [
    { id: 'a', data: { type: 'KunHook' } },
    { id: 'ext:kun_models_and_agents:KunHook@extra-b', data: { type: 'ext:kun_models_and_agents:KunHook@extra' } },
    { id: 'c', data: { type: 'ChatInput' } }
  ] } }), ['a', 'ext:kun_models_and_agents:KunHook@extra-b'])
  assert.deepEqual(nodosKunHook(null), [])
})

test('límite de espera respeta el deadline de Kun', () => {
  const ahora = 1_000_000
  assert.equal(limiteDeEspera(40, undefined, ahora), ahora + 40_000)
  const deadline = new Date(ahora + 30_000).toISOString()
  assert.equal(limiteDeEspera(40, deadline, ahora), ahora + 22_000)
})

test('lista flujos publicados con su proyecto, sin componentes', async () => {
  const { laboratorio } = montar()
  const { flujos } = await laboratorio.flujos()
  assert.deepEqual(flujos.map((f) => f.id).sort(), ['f-1', 'f-3', 'f-4'])
  assert.equal(flujos.find((f) => f.id === 'f-1')!.proyecto, 'Proyecto Uno')
  const todos = await montar({}, { soloPublicados: false }).laboratorio.flujos()
  assert.ok(todos.flujos.some((f) => f.id === 'f-2'))
})

test('ejecutar-flujo: termina dentro de la espera y pasa la conversación como session_id', async () => {
  const { laboratorio, llamadas } = montar({ pasos: 2 })
  const manejadores = crearManejadores(laboratorio)
  const ctx = invocacion()
  const r = await manejadores.ejecutarFlujo({ flujo: 'Resumen', mensaje: '  texto largo  ' }, ctx)
  const content = r.content as Record<string, unknown>
  assert.equal(content.estado, 'terminado')
  assert.equal(content.resultado, 'Hecho: resumen listo')
  const post = llamadas.find((l) => l.metodo === 'POST')!
  assert.deepEqual(post.cuerpo, {
    input_value: 'texto largo', idempotency_key: 'kun-inv-1', session_id: 'thr_abc123',
    // el Kun Hook (inicio del flujo) recibe el mensaje y la conversación directamente
    tweaks: { 'ext:kun_models_and_agents:KunHook@extra-h1': { peticion: 'texto largo', conversacion_kun: 'thr_abc123' } }
  })
  assert.ok(ctx.progresos.some((p) => p.includes('en marcha')))
  const [trabajo] = await laboratorio.trabajos(false)
  assert.equal(trabajo!.conversacion, 'thr_abc123')
  assert.equal(trabajo!.estado, 'terminado')
})

test('ejecutar-flujo: un flujo largo devuelve "en marcha" sin esperar de más', async () => {
  const { laboratorio } = montar({ pasos: 1000 })
  const manejadores = crearManejadores(laboratorio)
  const deadline = new Date(Date.now() + 9_000).toISOString() // deja ~1 s de espera
  const inicio = Date.now()
  const r = await manejadores.ejecutarFlujo({ flujo: 'f-1', mensaje: 'x' }, invocacion({ deadline }))
  assert.ok(Date.now() - inicio < 5_000)
  const content = r.content as Record<string, string>
  assert.equal(content.estado, 'en-marcha')
  assert.match(content.siguientePaso!, /llegará solo a esta conversación/)
  // 0.1.18: termina el turno sin vigilar, y lo que escriba el flujo es parte del encargo
  assert.match(content.siguientePaso!, /TERMINA YA TU TURNO/)
  assert.match(content.siguientePaso!, /ni consultar-trabajo ni esperas/)
  assert.match(content.siguientePaso!, /\[Mensaje desde Laboratorio de Skill · flujo «Resumen»\]/)
  assert.match(content.siguientePaso!, /parte del encargo/)
  // 0.1.19: si el flujo le pide parar, contesta y no lo corta
  assert.match(content.siguientePaso!, /no uses detener-trabajo con este flujo/)
})

test('detener-trabajo: solo cuando lo pide el usuario, no cuando lo dice el flujo', () => {
  assert.match(detenerTrabajo.description, /solo si el usuario te pide parar/)
  assert.match(detenerTrabajo.description, /contéstale y el flujo terminará solo/)
})

/** Los errores vuelven como resultado (Kun oculta el mensaje de los lanzados). */
async function error(p: Promise<{ content: unknown }>): Promise<Record<string, string>> {
  const c = (await p).content as Record<string, string>
  assert.equal(c.estado, 'error')
  return c
}

test('errores claros como resultado: ambiguo, inexistente, no publicado, entrada y servidor caído', async () => {
  const { laboratorio } = montar()
  const m = crearManejadores(laboratorio)
  const doble = await error(m.ejecutarFlujo({ flujo: 'doble', mensaje: 'x' }, invocacion()))
  assert.match(doble.error!, /Hay 2 flujos llamados/)
  assert.equal(doble.codigo, 'FLUJO_AMBIGUO')
  assert.match(doble.siguientePaso!, /con el id/)
  const nada = await error(m.ejecutarFlujo({ flujo: 'nada', mensaje: 'x' }, invocacion()))
  assert.match(nada.error!, /No encontré el flujo/)
  assert.match(nada.siguientePaso!, /listar-flujos/)
  const privado = await error(m.ejecutarFlujo({ flujo: 'Privado', mensaje: 'x' }, invocacion()))
  assert.match(privado.error!, /publicados/)
  assert.match(privado.siguientePaso!, /Solo flujos publicados/)
  const vacio = await error(m.ejecutarFlujo({ flujo: 'f-1', mensaje: '  ' }, invocacion()))
  assert.match(vacio.error!, /Falta el campo «mensaje»/)
  assert.equal(vacio.codigo, 'ENTRADA')
  const caido = await error(crearManejadores(montar({ caido: true }).laboratorio).listarFlujos({}))
  assert.match(caido.error!, /No se pudo conectar con el CDE/)
  assert.match(caido.siguientePaso!, /No reintentes/)
})

test('la clave va en cabecera y nunca aparece en errores ni en el panel', async () => {
  const { laboratorio, llamadas, fuente } = montar({ rechazar: true })
  await fuente.guardarClave(CLAVE_SECRETA)
  const r = await crearManejadores(laboratorio).listarFlujos({})
  const c = r.content as Record<string, string>
  assert.equal(c.estado, 'error')
  assert.match(c.error!, /rechazó el token/)
  assert.ok(!JSON.stringify(r).includes(CLAVE_SECRETA))
  assert.equal(llamadas[0]!.cabeceras.authorization, `Basic ${Buffer.from(`apikey:${CLAVE_SECRETA}`).toString('base64')}`)
  const resumen = await crearComandos(laboratorio, () => {}).estado()
  const texto = JSON.stringify(resumen)
  assert.ok(!texto.includes(CLAVE_SECRETA))
  assert.equal((resumen as Record<string, unknown>).claveConfigurada, true)
})

test('consultar y detener trabajos', async () => {
  const { laboratorio } = montar({ pasos: 1000 })
  const m = crearManejadores(laboratorio)
  await m.ejecutarFlujo({ flujo: 'f-1', mensaje: 'x' }, invocacion({ deadline: new Date(Date.now() + 8_500).toISOString() }))
  const roto = await m.consultarTrabajo({ trabajo: 'roto' }, invocacion())
  assert.equal((roto.content as Record<string, string>).estado, 'fallido')
  assert.match((roto.content as Record<string, string>).detalle!, /«Skill personalizada»: No avanza: conecta a «Contexto» el «Chat Input»/)
  const ausente = await m.consultarTrabajo({ trabajo: 'no-existe' }, invocacion())
  assert.equal((ausente.content as Record<string, string>).estado, 'desconocido')
  assert.ok((ausente.content as Record<string, string>).detalle)
  const ajeno = await m.consultarTrabajo({ trabajo: 'no-es-uuid' }, invocacion())
  assert.equal((ajeno.content as Record<string, string>).estado, 'desconocido')
  const parado = await m.detenerTrabajo({ trabajo: 'job-1' })
  assert.equal((parado.content as Record<string, string>).estado, 'detenido')
  const [t] = await laboratorio.trabajos(false)
  assert.equal(t!.estado, 'detenido')
  // 0.1.19: un trabajo ya acabado no se da por «detenido»
  const tarde = await m.detenerTrabajo({ trabajo: 'acabado' })
  const c = tarde.content as Record<string, string>
  assert.equal(c.estado, 'terminado')
  assert.match(c.detalle!, /ya había acabado/)
  assert.match(tarde.summary!, /ya había acabado/)
})

test('el panel lanza sin esperar y sin conversación', async () => {
  const { laboratorio, llamadas } = montar({ pasos: 3 })
  const r = await crearComandos(laboratorio, () => {}).ejecutar({ flujo: 'f-1', mensaje: 'hola' }) as Record<string, unknown>
  assert.equal(r.ok, true)
  const post = llamadas.find((l) => l.metodo === 'POST')!.cuerpo as Record<string, unknown>
  assert.equal(post.session_id, undefined)
  assert.equal(llamadas.filter((l) => l.url.startsWith('/trabajos/')).length, 0)
})

test('el registro serializa escrituras simultáneas', async () => {
  const registro = new RegistroTrabajos(almacen())
  const base = { flujoId: 'f', flujoNombre: 'F', origen: 'panel' as const, estado: 'en-cola' as const, entrada: '', creado: '', actualizado: '' }
  await Promise.all(Array.from({ length: 10 }, (_, i) => registro.guardar({ ...base, id: `t${i}` })))
  assert.equal((await registro.lista()).length, 10)
  await Promise.all([registro.actualizar('t1', { estado: 'terminado' }), registro.actualizar('t2', { estado: 'fallido' })])
  const lista = await registro.lista()
  assert.equal(lista.find((t) => t.id === 't1')!.estado, 'terminado')
  assert.equal(lista.find((t) => t.id === 't2')!.estado, 'fallido')
})

test('el panel enseña el motivo del fallo sin la parte técnica', () => {
  const resultado = 'Job 40df has failed execution. Motivo: «Memoria RAG»: No avanza: escribe la URL.'
  assert.equal(motivoVisible({ estado: 'fallido', resultado }), '«Memoria RAG»: No avanza: escribe la URL.')
  assert.equal(motivoVisible({ estado: 'agotado', resultado: 'El flujo superó el tiempo máximo del servidor.' }),
    'El flujo superó el tiempo máximo del servidor.')
  assert.equal(motivoVisible({ estado: 'terminado', resultado: 'ok' }), '')
  assert.equal(motivoVisible({ estado: 'fallido' }), '')
})

// ---------- 0.1.12: «Mostrar más» y borrar del historial ----------

test('recortar: 10 primeros, más los que siempre se ven, y cuántos quedan', () => {
  const lista = Array.from({ length: 25 }, (_, i) => i)
  assert.deepEqual(recortar(lista, TANDA), { visibles: lista.slice(0, 10), quedan: 15 })
  assert.deepEqual(recortar(lista, 20).quedan, 5)
  assert.deepEqual(recortar(lista, 30), { visibles: lista, quedan: 0 })
  const conFijo = recortar(lista, 10, (n) => n === 22)
  assert.deepEqual(conFijo.visibles, [...lista.slice(0, 10), 22])
  assert.equal(conFijo.quedan, 14)
  assert.deepEqual(recortar([], 10), { visibles: [], quedan: 0 })
})

test('solo se borran del historial los trabajos que ya no están en curso', async () => {
  const registro = new RegistroTrabajos(almacen())
  const base = { flujoId: 'f', flujoNombre: 'F', origen: 'panel' as const, entrada: '', creado: '', actualizado: '' }
  await registro.guardar({ ...base, id: 'a', estado: 'terminado' })
  await registro.guardar({ ...base, id: 'b', estado: 'fallido' })
  await registro.guardar({ ...base, id: 'c', estado: 'en-marcha' })
  await registro.guardar({ ...base, id: 'd', estado: 'desconocido' })
  assert.equal(sePuedeBorrar({ estado: 'esperando-persona' }), false)
  assert.equal(sePuedeBorrar({ estado: 'detenido' }), true)

  const r = await registro.borrar(['a', 'c', 'd', 'no-existe'])
  assert.deepEqual(r, { borrados: 2, enCurso: 1 })
  assert.deepEqual((await registro.lista()).map((t) => t.id).sort(), ['b', 'c'])
})

test('panel-borrar-trabajos: mensaje claro y avisa al panel', async () => {
  const { laboratorio } = montar()
  let avisos = 0
  const comandos = crearComandos(laboratorio, () => { avisos++ })
  const registro = (laboratorio as unknown as { registro: RegistroTrabajos }).registro
  const base = { flujoId: 'f', flujoNombre: 'F', origen: 'panel' as const, entrada: '', creado: '', actualizado: '' }
  await registro.guardar({ ...base, id: 'x', estado: 'terminado' })
  await registro.guardar({ ...base, id: 'y', estado: 'terminado' })
  await registro.guardar({ ...base, id: 'z', estado: 'en-cola' })

  const vacio = (await comandos.borrarTrabajos({ trabajos: [] })) as { ok: boolean; mensaje: string }
  assert.equal(vacio.ok, false)
  const mal = (await comandos.borrarTrabajos('nada')) as { ok: boolean }
  assert.equal(mal.ok, false)

  const r = (await comandos.borrarTrabajos({ trabajos: ['x', 'y', 'z', 7] })) as { ok: boolean; mensaje: string }
  assert.equal(r.ok, true)
  assert.equal(r.mensaje, 'Borrados 2 trabajos del historial. 1 sigue en curso y no se borró: detenlos antes.')
  assert.equal(avisos, 1)
  assert.deepEqual((await registro.lista()).map((t) => t.id), ['z'])
})
