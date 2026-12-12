/**
 * Puente en tiempo real con el CDE (Action Cable, /cable/kun).
 *
 * Mientras Kun está abierto, la extensión mantiene un WebSocket con el CDE (sale
 * de este equipo: el CDE nunca entra en él). Por ahí el Laboratorio queda
 * «en línea» con este Kun, y los nodos Kun Agent y Kun Hook le piden cosas a
 * Kun: leer conversaciones, mandar un mensaje, esperar la respuesta… La
 * extensión las hace en el Kun de este equipo (URL y token de runtime.json o de
 * Ajustes) y devuelve la respuesta por el mismo WebSocket. El token de Kun no
 * sale de este equipo.
 *
 * Solo se atienden las rutas de Kun que usan los nodos (RUTAS); cualquier otra
 * se rechaza con 403 sin llegar a Kun.
 *
 * «VIGILAR» (esperar a que Kun conteste): la extensión mira la conversación en
 * su Kun local cada segundo y solo responde cuando cambia (firmaConversacion) o
 * pasan los segundos pedidos; así el CDE no pregunta cada 2 s por la red.
 * Además llegan avisos del proyecto ({tipo: "trabajo"}: un trabajo cambió de
 * estado) para actualizar el panel al momento.
 *
 * Protocolo de Action Cable (actioncable-v1-json): welcome → subscribe →
 * confirm_subscription; el servidor manda ping cada 3 s; los mensajes del canal
 * llegan como {identifier, message}; la respuesta va con command "message".
 */

import { normalizarServidor } from '../configuracion/ajustes.js'

export type EstadoPuente = 'apagado' | 'conectando' | 'conectado' | 'rechazado' | 'sin-websocket'

type KunLocal = { url: string; token: string }

type Peticion = { tipo: 'peticion'; id: string; metodo: string; ruta: string; cuerpo?: unknown; segundos?: number }

/** Aviso del CDE: un trabajo en segundo plano del proyecto cambió de estado (cde_avisos.py). */
export type AvisoTrabajo = { tipo: 'trabajo'; id: string; flujo: string; estado: string }

export type Respuesta = { id: string; estado: number; cuerpo: string; error?: string }

type FuenteConexion = { servidor: () => Promise<string>; clave: () => Promise<string> }

const CANAL = JSON.stringify({ channel: 'LaboratorioKunChannel' })
const ID = '[A-Za-z0-9_-]{1,128}'
/** Las rutas de Kun que usan los nodos Kun Agent y Kun Hook (kun_api.py del Laboratorio). */
export const RUTAS: ReadonlyArray<[string, RegExp]> = [
  ['GET', /^\/v1\/threads(\?limit=\d{1,4})?$/],
  ['GET', new RegExp(`^/v1/threads/${ID}$`)],
  ['GET', /^\/v1\/agents\/creation-models$/],
  ['GET', /^\/health$/],
  ['VIGILAR', new RegExp(`^/v1/threads/${ID}$`)],
  ['POST', /^\/v1\/threads$/],
  ['POST', new RegExp(`^/v1/threads/${ID}/turns$`)],
  ['POST', new RegExp(`^/v1/threads/${ID}/turns/${ID}/(interrupt|steer)$`)]
]
const MAX_CUERPO = 4 * 1024 * 1024
const ESPERA_MAX_MS = 60_000
/** Sin ping del servidor en este tiempo, la conexión se da por muerta y se reabre. */
const SILENCIO_MS = 20_000

const txt = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

/** Lo que cambia cuando pasa algo en la conversación. El motor (kun_api.firma) la calcula igual. */
export function firmaConversacion(d: Record<string, unknown>): string {
  const turnos = Array.isArray(d.turns) ? d.turns : []
  const ultimo = (turnos.length && typeof turnos[turnos.length - 1] === 'object' ? turnos[turnos.length - 1] : {}) as Record<string, unknown>
  const largo = (v: unknown) => (Array.isArray(v) ? v.length : 0)
  return [txt(d.latestSeq), txt(d.status), String(largo(d.pendingApprovalIds)), String(largo(d.pendingUserInputIds)), String(turnos.length), txt(ultimo?.status)].join('|')
}

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms))

export const rutaPermitida = (metodo: string, ruta: string): boolean =>
  RUTAS.some(([m, patron]) => m === metodo && patron.test(ruta))

/** wss://<cde>/cable/kun?proyecto=<p> a partir de la URL de la API (…/projects/<p>/laboratorio/api). */
export function direccionPuente(servidor: string): string | undefined {
  const base = normalizarServidor(servidor)
  const m = /^(https?):\/\/([^/]+)(.*)\/projects\/([^/]+)\/laboratorio\/api$/i.exec(base)
  if (!m) return undefined
  const [, protocolo, host, prefijo, proyecto] = m
  return `${protocolo!.toLowerCase() === 'https' ? 'wss' : 'ws'}://${host}${prefijo}/cable/kun?proyecto=${encodeURIComponent(decodeURIComponent(proyecto!))}`
}

/** Hace la petición en el Kun de este equipo. Nunca lanza: un fallo de red vuelve con estado 0. */
export async function atenderEnKun(peticion: Peticion, kun: () => Promise<KunLocal>): Promise<Respuesta> {
  const metodo = String(peticion.metodo || 'GET').toUpperCase()
  const ruta = String(peticion.ruta || '')
  if (!rutaPermitida(metodo, ruta)) {
    return { id: peticion.id, estado: 403, cuerpo: JSON.stringify({ code: 'RUTA_NO_PERMITIDA', message: `La extensión no atiende ${metodo} ${ruta.split('?')[0]}.` }) }
  }
  let destino: KunLocal
  try {
    destino = await kun()
  } catch (error) {
    return { id: peticion.id, estado: 0, cuerpo: '', error: error instanceof Error ? error.message : String(error) }
  }
  if (metodo === 'VIGILAR') return vigilar(peticion, destino)
  const segundos = Math.min(Math.max(Number(peticion.segundos) || 30, 5), 600)
  try {
    const r = await fetch(`${destino.url}${ruta}`, {
      method: metodo,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${destino.token}`,
        ...(peticion.cuerpo !== undefined && peticion.cuerpo !== null ? { 'content-type': 'application/json' } : {})
      },
      ...(peticion.cuerpo !== undefined && peticion.cuerpo !== null ? { body: JSON.stringify(peticion.cuerpo) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(segundos * 1000)
    })
    let cuerpo = await r.text()
    if (cuerpo.length > MAX_CUERPO) cuerpo = cuerpo.slice(0, MAX_CUERPO)
    return { id: peticion.id, estado: r.status, cuerpo: destino.token ? cuerpo.split(destino.token).join('***') : cuerpo }
  } catch (error) {
    const texto = error instanceof Error ? error.message : String(error)
    return { id: peticion.id, estado: 0, cuerpo: '', error: /abort|timeout/i.test(texto) ? `Kun no respondió en ${segundos} s` : `Kun no responde en ${destino.url}` }
  }
}

/** Mira la conversación en el Kun local cada segundo y contesta cuando cambia su firma o se acaba el tiempo. */
async function vigilar(peticion: Peticion, destino: KunLocal): Promise<Respuesta> {
  const pedido = (peticion.cuerpo ?? {}) as { firma?: unknown; segundos?: unknown }
  const previa = String(pedido.firma ?? '')
  const hasta = Date.now() + Math.min(Math.max(Number(pedido.segundos) || 25, 1), 55) * 1000
  const leer: Peticion = { tipo: 'peticion', id: peticion.id, metodo: 'GET', ruta: peticion.ruta, segundos: 15 }
  for (;;) {
    const r = await atenderEnKun(leer, async () => destino)
    if (r.estado !== 200) return { ...r, id: peticion.id }
    let cambio = true
    try {
      cambio = firmaConversacion(JSON.parse(r.cuerpo) as Record<string, unknown>) !== previa
    } catch {
      cambio = true
    }
    if (cambio || Date.now() >= hasta) return { ...r, id: peticion.id }
    await dormir(1000)
  }
}

type SocketMinimo = {
  readyState: number
  send(datos: string): void
  close(): void
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: ((e: unknown) => void) | null
  onerror: ((e: unknown) => void) | null
}

type CrearSocket = (url: string, protocolos: string[], cabeceras: Record<string, string>) => SocketMinimo

const crearSocketNode: CrearSocket | undefined =
  typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function'
    ? (url, protocolos, cabeceras) => {
        const Ws = (globalThis as unknown as { WebSocket: new (u: string, o: unknown) => SocketMinimo }).WebSocket
        // El WebSocket de Node (undici) admite cabeceras; si no, el token va también en el subprotocolo.
        return new Ws(url, { protocols: protocolos, headers: cabeceras })
      }
    : undefined

export class Puente {
  private socket: SocketMinimo | undefined
  private espera = 2000
  private reintento: ReturnType<typeof setTimeout> | undefined
  private vigilante: ReturnType<typeof setInterval> | undefined
  private ultimaSenal = 0
  private parado = true
  private clave = ''
  private _estado: EstadoPuente = 'apagado'
  private _motivo = ''

  constructor(
    private readonly conexion: FuenteConexion,
    private readonly kun: () => Promise<KunLocal>,
    private readonly alCambiar: () => void = () => {},
    private readonly crear: CrearSocket | undefined = crearSocketNode,
    private readonly alAvisar: (aviso: AvisoTrabajo) => void = () => {}
  ) {}

  get estado(): EstadoPuente {
    return this._estado
  }

  get motivo(): string {
    return this._motivo
  }

  /** Abre (o reabre con los ajustes actuales) el WebSocket. */
  async iniciar(): Promise<void> {
    this.parar()
    this.parado = false
    if (!this.crear) return this.cambiar('sin-websocket', 'Este Kun no trae WebSocket: los nodos Kun no lo verán en línea.')
    const [servidor, clave] = await Promise.all([this.conexion.servidor(), this.conexion.clave()])
    const url = direccionPuente(servidor)
    if (!url || !clave) return this.cambiar('apagado', 'Falta la URL de la API del CDE o el token.')
    if (!url.startsWith('wss://') && !/^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(url)) {
      return this.cambiar('apagado', 'El tiempo real solo va por https (wss://).')
    }
    this.clave = clave
    this.abrir(url)
  }

  parar(): void {
    this.parado = true
    if (this.reintento) clearTimeout(this.reintento)
    if (this.vigilante) clearInterval(this.vigilante)
    this.reintento = undefined
    this.vigilante = undefined
    const s = this.socket
    this.socket = undefined
    if (s) {
      s.onclose = null
      try {
        s.close()
      } catch {
        // ya cerrado
      }
    }
    if (this._estado !== 'sin-websocket') this.cambiar('apagado', '')
  }

  private abrir(url: string): void {
    this.cambiar('conectando', '')
    let s: SocketMinimo
    try {
      s = this.crear!(url, ['actioncable-v1-json', `cde-token.${this.clave}`], {
        authorization: `Basic ${Buffer.from(`apikey:${this.clave}`).toString('base64')}`
      })
    } catch (error) {
      this.cambiar('rechazado', error instanceof Error ? error.message : String(error))
      return this.programar(url)
    }
    this.socket = s
    this.ultimaSenal = Date.now()
    s.onmessage = (e) => this.recibir(s, String(e.data))
    s.onclose = () => {
      if (this.socket !== s) return
      this.socket = undefined
      if (this._estado !== 'rechazado') this.cambiar('conectando', 'Conexión con el CDE cortada: reintentando…')
      this.programar(url)
    }
    s.onerror = () => {
      // onclose llega después y reintenta
    }
    if (this.vigilante) clearInterval(this.vigilante)
    this.vigilante = setInterval(() => {
      if (this.socket === s && Date.now() - this.ultimaSenal > SILENCIO_MS) {
        try {
          s.close()
        } catch {
          // ya cerrado
        }
        s.onclose?.({})
      }
    }, 5000)
  }

  private programar(url: string): void {
    if (this.parado) return
    if (this.reintento) clearTimeout(this.reintento)
    this.reintento = setTimeout(() => this.abrir(url), this.espera)
    this.espera = Math.min(this.espera * 2, ESPERA_MAX_MS)
  }

  private recibir(s: SocketMinimo, texto: string): void {
    this.ultimaSenal = Date.now()
    let datos: { type?: string; identifier?: string; message?: unknown; reason?: string; reconnect?: boolean }
    try {
      datos = JSON.parse(texto)
    } catch {
      return
    }
    switch (datos.type) {
      case 'welcome':
        s.send(JSON.stringify({ command: 'subscribe', identifier: CANAL }))
        return
      case 'ping':
        return
      case 'confirm_subscription':
        this.espera = 2000
        this.cambiar('conectado', '')
        return
      case 'reject_subscription':
        this.cambiar('rechazado', 'El CDE no aceptó la suscripción.')
        return
      case 'disconnect':
        if (datos.reason === 'unauthorized') {
          this.cambiar('rechazado', 'El CDE rechazó el token (o falta el permiso «Usar la API del Laboratorio»).')
          this.espera = ESPERA_MAX_MS
        }
        return
    }
    const mensaje = datos.message as Peticion | AvisoTrabajo | undefined
    if (datos.identifier === CANAL && mensaje?.tipo === 'trabajo' && typeof mensaje.id === 'string') {
      this.alAvisar(mensaje)
      return
    }
    if (datos.identifier === CANAL && mensaje?.tipo === 'peticion' && typeof mensaje.id === 'string') {
      void atenderEnKun(mensaje, this.kun).then((respuesta) => {
        if (this.socket !== s || s.readyState !== 1) return
        s.send(JSON.stringify({ command: 'message', identifier: CANAL, data: JSON.stringify({ action: 'responder', ...respuesta }) }))
      })
    }
  }

  private cambiar(estado: EstadoPuente, motivo: string): void {
    const cambio = estado !== this._estado || motivo !== this._motivo
    this._estado = estado
    this._motivo = motivo
    if (cambio) this.alCambiar()
  }
}
