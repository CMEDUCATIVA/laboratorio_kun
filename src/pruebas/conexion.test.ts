import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { ConfigurationApi, JsonValue, NetworkRequest, NetworkResponse, ScopedStorageApi } from '@kun/extension-api'
import { COMANDOS, terminadosDesde, type Trabajo } from '../compartido/contrato.js'
import { Conexion } from '../host/conexion/conexion.js'
import { CLAVES, FuenteAjustes, normalizarServidor, seccionDe } from '../host/configuracion/ajustes.js'
import { leerKunLocal, normalizarUrlKun } from '../host/kun/local.js'
import { crearComandosConexion } from '../host/panel/comandos.js'
import { comprobarDireccion } from '../host/servidor/red-node.js'

// ---------- dobles ----------

const CLAVE = 'sk-clave-del-laboratorio-123'
const TOKEN = 'token-de-kun-secreto-456'
const LAB = 'https://cde.ejemplo.com/projects/demo/laboratorio/api'
const BASE = new URL(LAB).pathname
const KUN = 'http://127.0.0.1:18899'

function almacen(): ScopedStorageApi {
  const datos = new Map<string, JsonValue>()
  return {
    async get(k) { return datos.get(k) as never },
    async set(k, v) { datos.set(k, v) },
    async delete(k) { return datos.delete(k) },
    async keys() { return [...datos.keys()] }
  }
}

function configuracion(valores: Record<string, JsonValue> = {}): ConfigurationApi & { valores: Record<string, JsonValue> } {
  return {
    valores,
    onDidChange: () => ({ dispose() {} }),
    async get(_s, k) { return valores[k] as never },
    async update(_s, k, v) { valores[k] = v },
    async keys() { return Object.keys(valores) }
  }
}

type Opciones = {
  /** El CDE exige este token (si no, responde a todo). */
  exigeClave?: string
  /** El CDE responde, pero el motor del Laboratorio no. */
  motorCaido?: boolean
}

const basica = (clave: string) => `Basic ${Buffer.from(`apikey:${clave}`).toString('base64')}`

function mundo(op: Opciones = {}) {
  const llamadas: { metodo: string; url: string; cuerpo?: Record<string, unknown>; cabeceras: Record<string, string> }[] = []
  const r = (status: number, cuerpo?: unknown): NetworkResponse => ({
    status, headers: {}, body: cuerpo === undefined ? '' : JSON.stringify(cuerpo), bodyEncoding: 'utf8', truncated: false
  })
  const red = {
    async fetch(peticion: NetworkRequest): Promise<NetworkResponse> {
      const url = new URL(peticion.url)
      const cabeceras = peticion.headers ?? {}
      const metodo = peticion.method ?? 'GET'
      llamadas.push({ metodo, url: url.origin + url.pathname + url.search, cabeceras, ...(peticion.body ? { cuerpo: JSON.parse(peticion.body) } : {}) })
      const ruta = url.pathname.slice(BASE.length)
      if (op.exigeClave && cabeceras.authorization !== basica(op.exigeClave)) {
        return r(401, { codigo: 'sin_token', mensaje: 'Falta un token del CDE válido.' })
      }
      if (ruta === '/estado') return r(200, { proyecto: 'demo', nombre: 'Demo', usuario: 'ana', nivel: 'editor', motor: !op.motorCaido })
      if (ruta === '/proyectos') return r(200, [])
      if (ruta === '/flujos') {
        return r(200, [
          { id: 'f-1', name: 'Uno', mcp_enabled: true },
          { id: 'f-2', name: 'Dos', mcp_enabled: false },
          { id: 'f-3', name: 'Tres', mcp_enabled: false }
        ])
      }
      return r(404, { codigo: 'no_encontrado', mensaje: 'No encontrado.' })
    }
  }
  return { red, llamadas }
}

async function montar(op: Opciones & { clave?: string; kunLocal?: boolean; ajustes?: Record<string, JsonValue> } = {}) {
  const { red, llamadas } = mundo(op)
  const config = configuracion({ servidor: LAB, ...op.ajustes })
  const global = almacen()
  const ajustes = new FuenteAjustes(config, global)
  if (op.clave) await ajustes.guardarClave(op.clave)
  const leerKun = async () => {
    if (op.kunLocal === false) throw new Error('No encuentro el Kun de este equipo')
    return { url: KUN, token: TOKEN }
  }
  const conexion = new Conexion(red, ajustes, leerKun)
  return { conexion, llamadas, config, ajustes, global }
}

// ---------- direcciones y runtime.json ----------

test('normaliza la dirección del servidor y la URL de Kun', () => {
  assert.equal(normalizarServidor('cde.ejemplo.com/projects/demo/laboratorio/api/'), LAB)
  assert.equal(normalizarServidor('https://cde.ejemplo.com/projects/demo/laboratorio/conexion'), LAB)
  assert.equal(normalizarServidor('http://127.0.0.1:3000/projects/demo/laboratorio'), 'http://127.0.0.1:3000/projects/demo/laboratorio/api')
  // otro protocolo no se convierte en https://ftp://…
  assert.equal(normalizarServidor('ftp://x'), 'ftp://x')
  assert.equal(normalizarUrlKun(`${KUN}/`), KUN)
  assert.throws(() => normalizarUrlKun('18899'), /URL de Kun/)
})

test('lee URL y token de runtime.json y explica lo que falta', async () => {
  const json = JSON.stringify({ baseUrl: `${KUN}/`, runtimeToken: ` ${TOKEN} `, port: 18899 })
  assert.deepEqual(await leerKunLocal(async () => json), { url: KUN, token: TOKEN })
  await assert.rejects(leerKunLocal(async () => { throw new Error('ENOENT') }), /¿Está abierto\?/)
  await assert.rejects(leerKunLocal(async () => '{roto'), /no se puede leer/)
  await assert.rejects(leerKunLocal(async () => JSON.stringify({ baseUrl: KUN })), /no trae el token/)
})

// ---------- bloque 1: laboratorio ----------

test('probar dice quién eres, en qué proyecto y cuántos flujos ves, con el token en HTTP Basic', async () => {
  const { conexion, llamadas } = await montar({ clave: CLAVE, exigeClave: CLAVE })
  const r = await conexion.probar()
  assert.equal(r.ok, true, r.mensaje)
  assert.match(r.mensaje, /Conectado como ana al proyecto «Demo» · 3 flujos · 1 como herramienta/)
  assert.equal(r.servidorAbierto, false)
  assert.equal(llamadas.find((l) => l.url.endsWith('/estado'))!.cabeceras.authorization, basica(CLAVE))

  const motor = await (await montar({ clave: CLAVE, motorCaido: true })).conexion.probar()
  assert.equal(motor.ok, false)
  assert.match(motor.mensaje, /motor del Laboratorio no responde/)
})

test('probar explica un token rechazado o que falta, sin mostrarlo', async () => {
  const mala = await montar({ clave: CLAVE, exigeClave: 'otra' })
  const r = await mala.conexion.probar()
  assert.equal(r.ok, false)
  assert.match(r.mensaje, /rechazó el token/)
  assert.ok(!JSON.stringify(r).includes(CLAVE))

  const sin = await montar({ exigeClave: 'otra' })
  const r2 = await sin.conexion.probar()
  assert.match(r2.mensaje, /Falta el token del CDE/)
  assert.equal(sin.llamadas.length, 0)

  const sinUrl = await montar({ clave: CLAVE, ajustes: { servidor: '' } })
  assert.match((await sinUrl.conexion.probar()).mensaje, /Falta la URL de la API del CDE/)
})

test('la clave y el token van en Ajustes con nombres que Kun no bloquea', () => {
  // Mismas reglas que Kun 0.4.6: renderer (safe-text.ts) y servicio (extension-configuration-service.ts).
  const pareceCredencial = (k: string) => {
    const n = k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_')
    return /(?:^|_)(?:api_?key|secret|password|passphrase|credential|authorization|cookie|(?:access|refresh|id|auth|bearer)_token|private_?key)(?:_|$)/.test(n) ||
      /(?:api[-_.]?key|secret|token|password|credential|cookie|authorization)/i.test(k)
  }
  const m = JSON.parse(readFileSync(new URL('../../kun-extension.json', import.meta.url), 'utf8'))
  type Seccion = { id: string; title: string; order: number; properties: Record<string, { title: string }> }
  const secciones = m.contributes.settings as Seccion[]
  // Dos bloques: Kun arriba (order 0) y el laboratorio abajo (order 1, id de siempre).
  assert.deepEqual(secciones.map((s) => [s.id, s.title, s.order]), [['kun', 'Kun', 0], ['conexion', 'Laboratorio de Skill', 1]])
  assert.deepEqual(Object.keys(secciones[0]!.properties), ['kunDireccion', 'kunAcceso'])
  assert.deepEqual(Object.keys(secciones[1]!.properties), ['servidor', 'acceso', 'espera', 'soloPublicados'])
  const porId = new Map(secciones.map((s) => [s.id, s.properties]))
  for (const clave of Object.values(CLAVES)) {
    assert.ok(clave in porId.get(seccionDe(clave))!, clave)
    assert.ok(!pareceCredencial(clave), clave)
  }
  const propiedades = Object.assign({}, ...secciones.map((s) => s.properties)) as Record<string, { title: string }>
  assert.equal(propiedades.servidor!.title, 'URL de la API del CDE')
  assert.equal(propiedades.acceso!.title, 'Token del CDE')
  assert.equal(propiedades.kunAcceso!.title, 'Token de Kun')
})

test('la clave se lee de Ajustes y la de la 0.1.8 se mueve allí una vez', async () => {
  const { ajustes } = await montar({ ajustes: { acceso: `  ${CLAVE} ` } })
  assert.equal(await ajustes.clave(), CLAVE)

  const antigua = await montar()
  await antigua.global.set('clave-acceso', CLAVE)
  assert.equal(await antigua.ajustes.clave(), CLAVE)
  assert.equal(antigua.config.valores.acceso, CLAVE)
  assert.equal(await antigua.global.get('clave-acceso'), undefined)
})

// ---------- bloque 2: este Kun ----------

test('el estado de la vista nunca lleva la clave ni el token', async () => {
  const { conexion, llamadas } = await montar({ clave: CLAVE })
  const estado = await crearComandosConexion(conexion).estado()
  const texto = JSON.stringify(estado)
  assert.ok(!texto.includes(CLAVE) && !texto.includes(TOKEN))
  assert.deepEqual(estado, {
    servidor: LAB,
    claveConfigurada: true,
    kun: { detectado: true, url: KUN, origen: 'este-equipo' }
  })
  assert.equal(llamadas.length, 0, 'la vista no pregunta al CDE')
  const sinKun = await (await montar({ kunLocal: false })).conexion.estado()
  assert.equal(sinKun.kun.detectado, false)
})

test('dar de alta este Kun lo hace el administrador en «Conectar Kun»: solo se explica, sin el token', async () => {
  const { conexion, llamadas } = await montar({ clave: CLAVE })
  const r = await crearComandosConexion(conexion).registrarKun() as Record<string, unknown>
  assert.equal(r.ok, true)
  assert.match(String(r.mensaje), /«Conectar Kun»/)
  assert.match(String(r.mensaje), new RegExp(KUN.replace(/[.:/]/g, '\\$&')))
  assert.ok(!JSON.stringify(r).includes(TOKEN))
  assert.equal(llamadas.length, 0, 'no se escribe nada en el CDE')
})

test('URL y token de Kun aparecen escritos en Ajustes y siguen a Kun mientras nadie los cambie', async () => {
  const kun = { url: KUN, token: TOKEN }
  const config = configuracion({ servidor: LAB })
  const global = almacen()
  const ajustes = new FuenteAjustes(config, global)
  const conexion = new Conexion(mundo().red, ajustes, async () => kun)

  assert.equal(await conexion.sincronizarKun(), true)
  assert.equal(config.valores.kunDireccion, KUN)
  assert.equal(config.valores.kunAcceso, TOKEN)
  assert.ok(!JSON.stringify(await global.get('kun-autorrelleno')).includes(TOKEN), 'del token solo se guarda la huella')
  assert.equal(await conexion.sincronizarKun(), false, 'sin cambios no se reescribe')

  // Kun cambia de puerto y de token: se actualiza solo
  kun.url = 'http://127.0.0.1:18900'
  kun.token = 'token-nuevo-789'
  assert.equal(await conexion.sincronizarKun(), true)
  assert.equal(config.valores.kunDireccion, 'http://127.0.0.1:18900')
  assert.equal(config.valores.kunAcceso, 'token-nuevo-789')
  const estado = await conexion.estado()
  assert.deepEqual(estado.kun, { detectado: true, url: 'http://127.0.0.1:18900', origen: 'este-equipo' })

  // lo escrito a mano se respeta aunque Kun cambie
  config.valores.kunDireccion = 'https://kun.mi-tunel.com'
  config.valores.kunAcceso = 'token-a-mano'
  kun.url = 'http://127.0.0.1:18901'
  kun.token = 'token-otra-vez'
  await conexion.sincronizarKun()
  assert.equal(config.valores.kunDireccion, 'https://kun.mi-tunel.com')
  assert.equal(config.valores.kunAcceso, 'token-a-mano')
  assert.deepEqual((await conexion.estado()).kun, { detectado: true, url: 'https://kun.mi-tunel.com', origen: 'ajustes' })

  // vaciarlos vuelve a rellenarlos
  config.valores.kunDireccion = ''
  config.valores.kunAcceso = ''
  await conexion.sincronizarKun()
  assert.equal(config.valores.kunDireccion, 'http://127.0.0.1:18901')
  assert.equal(config.valores.kunAcceso, 'token-otra-vez')
})

test('sin Kun en este equipo, se usan la URL y el token escritos en Ajustes', async () => {
  const sin = await montar({ kunLocal: false })
  const r = await sin.conexion.registrarKun()
  assert.equal(r.ok, false)
  assert.match(r.mensaje, /Ajustes → Extensions → Laboratorio de Skill/)
  assert.equal(sin.llamadas.length, 0)

  const con = await montar({ kunLocal: false, ajustes: { kunDireccion: `${KUN}/`, kunAcceso: TOKEN } })
  const estado = await con.conexion.estado()
  assert.deepEqual(estado.kun, { detectado: true, url: KUN, origen: 'ajustes' })
  const ok = await con.conexion.registrarKun()
  assert.equal(ok.ok, true, ok.mensaje)
  assert.ok(!JSON.stringify(estado).includes(TOKEN))
})

// ---------- panel ----------

test('avisa solo de los trabajos que terminaron desde la última vez', () => {
  const t = (id: string, estado: Trabajo['estado']): Trabajo => ({
    id, estado, flujoId: 'f', flujoNombre: id, origen: 'agente', entrada: '', creado: '', actualizado: ''
  })
  const antes = [t('a', 'en-marcha'), t('b', 'en-cola'), t('c', 'terminado')]
  const ahora = [t('a', 'terminado'), t('b', 'en-marcha'), t('c', 'terminado'), t('d', 'fallido')]
  assert.deepEqual(terminadosDesde(antes, ahora).map((x) => x.id), ['a'])
})

test('el manifiesto declara y activa todos los comandos del panel', () => {
  const m = JSON.parse(readFileSync(new URL('../../kun-extension.json', import.meta.url), 'utf8'))
  const ids = (m.contributes.commands as { id: string }[]).map((c) => c.id)
  for (const id of Object.values(COMANDOS)) {
    assert.ok(ids.includes(id), id)
    assert.ok(m.activationEvents.includes(`onCommand:${id}`), id)
  }
})


test('el transporte al CDE solo admite https (http solo hacia este equipo) y sin credenciales en la URL', () => {
  assert.equal(comprobarDireccion(`${LAB}/estado`).hostname, 'cde.ejemplo.com')
  assert.ok(comprobarDireccion('http://127.0.0.1:3000/projects/demo/laboratorio/api/estado'))
  assert.ok(comprobarDireccion('http://localhost:3000/x'))
  assert.throws(() => comprobarDireccion('http://cde.ejemplo.com/x'), /https:\/\//)
  assert.throws(() => comprobarDireccion('https://yo:clave@cde.ejemplo.com/x'), /usuario ni contraseña/)
  assert.throws(() => comprobarDireccion('no es url'), /no es válida/)
})
