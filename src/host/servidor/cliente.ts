import type { NetworkApi } from '@kun/extension-api'

/**
 * Cliente HTTP de la API del Laboratorio en un CDE (página «API» del Laboratorio
 * de cada proyecto: …/projects/<proyecto>/laboratorio/api).
 *
 * Entra con el token personal del CDE (HTTP Basic, usuario `apikey`). El
 * transporte es el `fetch` de Node con reglas propias (servidor/red-node.ts):
 * la URL la pone cada cliente para su CDE. El token nunca aparece en errores ni
 * en textos devueltos.
 */

export type Transporte = Pick<NetworkApi, 'fetch'>

export type DatosConexion = { servidor: string; clave: string }

export class ErrorServidor extends Error {
  constructor(
    message: string,
    readonly codigo: string,
    readonly http?: number
  ) {
    super(message)
    this.name = 'ErrorServidor'
  }
}

type Opciones = { cuerpo?: unknown; segundos?: number }

const MAX_DETALLE = 300

export class ClienteServidor {
  constructor(
    private readonly transporte: Transporte,
    private readonly conexion: DatosConexion
  ) {}

  get direccion(): string {
    return this.conexion.servidor
  }

  get<T>(ruta: string, segundos = 15): Promise<T> {
    return this.pedir<T>('GET', ruta, { segundos })
  }

  post<T>(ruta: string, cuerpo: unknown, segundos = 30): Promise<T> {
    return this.pedir<T>('POST', ruta, { cuerpo, segundos })
  }

  borrar(ruta: string, segundos = 15): Promise<void> {
    return this.pedir<void>('DELETE', ruta, { segundos })
  }

  async pedir<T>(metodo: 'GET' | 'POST' | 'DELETE', ruta: string, opciones: Opciones = {}): Promise<T> {
    const url = `${this.conexion.servidor}${ruta}`
    const cabeceras: Record<string, string> = { accept: 'application/json' }
    if (opciones.cuerpo !== undefined) cabeceras['content-type'] = 'application/json'
    if (!this.conexion.servidor) {
      throw new ErrorServidor(
        'Falta la URL de la API del CDE. Cópiala de la página «API» del Laboratorio de tu proyecto y escríbela en Ajustes → Extensions → Laboratorio de Skill.',
        'SIN_URL'
      )
    }
    if (this.conexion.clave) {
      cabeceras.authorization = `Basic ${Buffer.from(`apikey:${this.conexion.clave}`).toString('base64')}`
    }

    let respuesta
    try {
      respuesta = await this.transporte.fetch({
        url,
        method: metodo,
        headers: cabeceras,
        ...(opciones.cuerpo !== undefined ? { body: JSON.stringify(opciones.cuerpo) } : {}),
        timeoutMs: Math.round((opciones.segundos ?? 15) * 1000)
      })
    } catch (error) {
      throw traducirFalloRed(error, this.conexion.servidor)
    }

    const texto = respuesta.bodyEncoding === 'base64'
      ? Buffer.from(respuesta.body, 'base64').toString('utf8')
      : respuesta.body
    if (respuesta.status >= 400) {
      throw errorHttp(respuesta.status, texto, this.conexion.clave)
    }
    if (!texto.trim()) return undefined as T
    try {
      return JSON.parse(texto) as T
    } catch {
      throw new ErrorServidor('El servidor respondió algo que no es JSON. ¿La URL es la de la página «API» del Laboratorio (termina en /laboratorio/api)?', 'RESPUESTA_INVALIDA', respuesta.status)
    }
  }
}

function ocultar(texto: string, clave: string): string {
  return clave ? texto.split(clave).join('***') : texto
}

/** Extrae el mensaje legible de un cuerpo de error del servidor. */
export function detalleDeError(texto: string): { codigo?: string; mensaje: string } {
  try {
    const json = JSON.parse(texto) as Record<string, unknown>
    // El CDE devuelve {codigo, mensaje}; el motor, {error, code, message} en el
    // nivel superior (v2) o envuelto en {detail: …} (v1).
    if (typeof json.mensaje === 'string') {
      return { ...(typeof json.codigo === 'string' ? { codigo: json.codigo } : {}), mensaje: json.mensaje }
    }
    const detalle = json.detail ?? (typeof json.code === 'string' || typeof json.message === 'string' ? json : undefined)
    if (detalle && typeof detalle === 'object' && !Array.isArray(detalle)) {
      const d = detalle as Record<string, unknown>
      const mensaje = [d.message, d.error].find((v): v is string => typeof v === 'string') ?? ''
      const motivo = motivoDeFallo(d.error_detail)
      const extra = motivo ? ` Motivo: ${motivo}` : ''
      return { codigo: typeof d.code === 'string' ? d.code : undefined, mensaje: `${mensaje}${extra}` }
    }
    if (typeof detalle === 'string') return { mensaje: detalle }
    if (Array.isArray(detalle)) {
      const primero = detalle[0] as Record<string, unknown> | undefined
      if (primero && typeof primero.msg === 'string') return { codigo: 'VALIDACION', mensaje: primero.msg }
    }
  } catch {
    // no es JSON: se usa el texto tal cual
  }
  return { mensaje: texto.trim() }
}

/**
 * El motivo real de un trabajo fallido. El servidor lo manda en `error_detail`,
 * como texto o como el mensaje de error del nodo que se paró ({text, data: {text}}).
 */
export function motivoDeFallo(detalle: unknown): string {
  if (typeof detalle === 'string') return detalle.trim()
  if (!detalle || typeof detalle !== 'object' || Array.isArray(detalle)) return ''
  const d = detalle as Record<string, unknown>
  const datos = (d.data && typeof d.data === 'object' ? d.data : {}) as Record<string, unknown>
  const texto = [datos.text, d.text, d.message, d.error].find((v): v is string => typeof v === 'string' && v.trim() !== '')
  if (!texto) return ''
  const nodo = typeof datos.sender_name === 'string' && datos.sender_name ? `«${datos.sender_name}»: ` : ''
  return `${nodo}${texto.trim()}`
}

function errorHttp(status: number, texto: string, clave: string): ErrorServidor {
  const { codigo, mensaje } = detalleDeError(texto)
  const detalle = ocultar(mensaje, clave).slice(0, MAX_DETALLE)
  if (status === 401 || status === 403) {
    return new ErrorServidor(
      status === 401
        ? `El CDE rechazó el token (HTTP 401). Genera uno en la página «API» del Laboratorio y escríbelo en Ajustes → Extensions → Laboratorio de Skill.${detalle ? ` Detalle: ${detalle}` : ''}`
        : `Sin permiso en el CDE (HTTP 403).${detalle ? ` ${detalle}` : ' Pide al administrador del proyecto el permiso «Usar la API del Laboratorio».'}`,
      codigo ?? 'SIN_ACCESO',
      status
    )
  }
  if (status === 404) {
    return new ErrorServidor(detalle || 'No encontrado en el servidor.', codigo ?? 'NO_ENCONTRADO', status)
  }
  return new ErrorServidor(`El servidor respondió HTTP ${status}.${detalle ? ` ${detalle}` : ''}`, codigo ?? `HTTP_${status}`, status)
}

function traducirFalloRed(error: unknown, servidor: string): ErrorServidor {
  if (error instanceof Error && error.name === 'ErrorDireccion') return new ErrorServidor(error.message, 'URL_NO_VALIDA')
  const texto = error instanceof Error ? error.message : String(error)
  if (/timeout|timed out|abort/i.test(texto)) {
    return new ErrorServidor(`El CDE (${servidor}) no respondió a tiempo.`, 'SIN_RESPUESTA')
  }
  return new ErrorServidor(
    `No se pudo conectar con el CDE en ${servidor}. Revisa la URL y la conexión a internet.`,
    'SIN_CONEXION'
  )
}
