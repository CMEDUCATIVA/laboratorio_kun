import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { atenderEnKun, direccionPuente, Puente, rutaPermitida } from '../host/puente/puente.js'

const TOKEN_KUN = 'token-kun-local-999'

test('la dirección del puente sale de la URL de la API del CDE', () => {
  assert.equal(direccionPuente('https://cde.ejemplo.com/projects/demo/laboratorio/api'), 'wss://cde.ejemplo.com/cable/kun?proyecto=demo')
  assert.equal(direccionPuente('cde.ejemplo.com/projects/demo/laboratorio/conexion'), 'wss://cde.ejemplo.com/cable/kun?proyecto=demo')
  assert.equal(direccionPuente('http://127.0.0.1:3000/projects/a-b/laboratorio/api'), 'ws://127.0.0.1:3000/cable/kun?proyecto=a-b')
  assert.equal(direccionPuente(''), undefined)
})

test('solo se atienden las rutas de Kun que usan los nodos', () => {
  assert.ok(rutaPermitida('GET', '/v1/threads?limit=200'))
  assert.ok(rutaPermitida('GET', '/v1/threads/thr_abc-1'))
  assert.ok(rutaPermitida('GET', '/v1/agents/creation-models'))
  assert.ok(rutaPermitida('POST', '/v1/threads'))
  assert.ok(rutaPermitida('POST', '/v1/threads/thr_1/turns'))
  assert.ok(rutaPermitida('POST', '/v1/threads/thr_1/turns/turn_2/steer'))
  assert.ok(!rutaPermitida('DELETE', '/v1/threads/thr_1'))
  assert.ok(!rutaPermitida('GET', '/v1/threads/../settings'))
  assert.ok(!rutaPermitida('POST', '/v1/settings'))
  assert.ok(!rutaPermitida('GET', '/v1/threads?limit=1&x=2'))
})

test('atiende la petición en el Kun local con su token y nunca lo devuelve', async () => {
  const vistas: { metodo?: string; url?: string; auth?: string; cuerpo: string }[] = []
  const kun = createServer((req, res) => {
    let cuerpo = ''
    req.on('data', (c) => (cuerpo += c))
    req.on('end', () => {
      vistas.push({ metodo: req.method, url: req.url, auth: req.headers.authorization, cuerpo })
      res.writeHead(req.url === '/v1/threads/no' ? 404 : 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, eco: TOKEN_KUN }))
    })
  })
  await new Promise<void>((r) => kun.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(kun.address() as AddressInfo).port}`
  try {
    const r = await atenderEnKun({ tipo: 'peticion', id: 'p1', metodo: 'POST', ruta: '/v1/threads/thr_1/turns', cuerpo: { prompt: 'hola' } }, async () => ({ url, token: TOKEN_KUN }))
    assert.equal(r.estado, 200)
    assert.ok(!r.cuerpo.includes(TOKEN_KUN), 'el token de Kun no sale')
    assert.equal(vistas[0]!.auth, `Bearer ${TOKEN_KUN}`)
    assert.deepEqual(JSON.parse(vistas[0]!.cuerpo), { prompt: 'hola' })
    const no = await atenderEnKun({ tipo: 'peticion', id: 'p2', metodo: 'GET', ruta: '/v1/threads/no' }, async () => ({ url, token: TOKEN_KUN }))
    assert.equal(no.estado, 404)
    const prohibida = await atenderEnKun({ tipo: 'peticion', id: 'p3', metodo: 'DELETE', ruta: '/v1/threads/x' }, async () => ({ url, token: TOKEN_KUN }))
    assert.equal(prohibida.estado, 403)
    assert.equal(vistas.length, 2, 'la prohibida no llega a Kun')
  } finally {
    kun.close()
  }
  const caido = await atenderEnKun({ tipo: 'peticion', id: 'p4', metodo: 'GET', ruta: '/health' }, async () => ({ url: 'http://127.0.0.1:1', token: 'x' }))
  assert.equal(caido.estado, 0)
  assert.match(caido.error!, /no responde/)
})

test('habla Action Cable: se suscribe, queda conectado y contesta las peticiones del canal', async () => {
  const enviados: Record<string, unknown>[] = []
  let socket: { onmessage: ((e: { data: unknown }) => void) | null; onclose: ((e: unknown) => void) | null } | undefined
  let abierto: { url: string; protocolos: string[]; cabeceras: Record<string, string> } | undefined
  const crear = (url: string, protocolos: string[], cabeceras: Record<string, string>) => {
    abierto = { url, protocolos, cabeceras }
    socket = { readyState: 1, send: (d: string) => enviados.push(JSON.parse(d)), close() {}, onopen: null, onmessage: null, onclose: null, onerror: null } as never
    return socket as never
  }
  let cambios = 0
  const puente = new Puente(
    { servidor: async () => 'https://cde.ejemplo.com/projects/demo/laboratorio/api', clave: async () => 'clave-cde-123' },
    async () => ({ url: 'http://127.0.0.1:1', token: 'k' }),
    () => cambios++,
    crear
  )
  await puente.iniciar()
  assert.equal(abierto!.url, 'wss://cde.ejemplo.com/cable/kun?proyecto=demo')
  assert.deepEqual(abierto!.protocolos, ['actioncable-v1-json', 'cde-token.clave-cde-123'])
  assert.equal(abierto!.cabeceras.authorization, `Basic ${Buffer.from('apikey:clave-cde-123').toString('base64')}`)
  assert.equal(puente.estado, 'conectando')
  const canal = JSON.stringify({ channel: 'LaboratorioKunChannel' })
  socket!.onmessage!({ data: JSON.stringify({ type: 'welcome' }) })
  assert.deepEqual(enviados[0], { command: 'subscribe', identifier: canal })
  socket!.onmessage!({ data: JSON.stringify({ type: 'confirm_subscription', identifier: canal }) })
  assert.equal(puente.estado, 'conectado')
  socket!.onmessage!({ data: JSON.stringify({ identifier: canal, message: { tipo: 'peticion', id: 'abc12345', metodo: 'DELETE', ruta: '/v1/x' } }) })
  await new Promise((r) => setTimeout(r, 50))
  const respuesta = enviados[1] as { command: string; data: string }
  assert.equal(respuesta.command, 'message')
  const datos = JSON.parse(respuesta.data)
  assert.equal(datos.action, 'responder')
  assert.equal(datos.id, 'abc12345')
  assert.equal(datos.estado, 403)
  socket!.onmessage!({ data: JSON.stringify({ type: 'disconnect', reason: 'unauthorized', reconnect: false }) })
  assert.equal(puente.estado, 'rechazado')
  puente.parar()
  assert.equal(puente.estado, 'apagado')
  assert.ok(cambios >= 3)
})
