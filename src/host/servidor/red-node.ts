import type { NetworkRequest, NetworkResponse } from '@kun/extension-api'
import type { Transporte } from './cliente.js'

/**
 * Transporte hacia el CDE por el `fetch` de Node.
 *
 * Cada cliente pone la URL de su propio CDE en Ajustes, y la red gestionada por
 * Kun (`context.network`) solo deja salir a los hosts fijados en el manifiesto
 * (`network:<host>`, sin comodín general). Por eso la conexión con el CDE va
 * por Node, como admite Kun para el código Node de una extensión, con estas
 * reglas propias:
 *
 *  - solo HTTPS (HTTP solo hacia este equipo: 127.0.0.1, localhost o ::1);
 *  - sin redirecciones (una redirección podría llevar el token a otro sitio);
 *  - el token solo va en la cabecera Authorization, nunca en la URL.
 *
 * Misma forma que `context.network.fetch`, así el cliente no cambia.
 */

const LOCALES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

export class ErrorDireccion extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ErrorDireccion'
  }
}

/** Comprueba que la URL se puede usar: HTTPS, o HTTP solo hacia este equipo. */
export function comprobarDireccion(url: string): URL {
  let destino: URL
  try {
    destino = new URL(url)
  } catch {
    throw new ErrorDireccion(`La URL «${url}» no es válida.`)
  }
  if (destino.username || destino.password) throw new ErrorDireccion('La URL no puede llevar usuario ni contraseña.')
  if (destino.protocol === 'https:') return destino
  if (destino.protocol === 'http:' && LOCALES.has(destino.hostname)) return destino
  throw new ErrorDireccion('La URL del CDE tiene que empezar por https:// (http:// solo para este equipo).')
}

export const redNode: Transporte = {
  async fetch(peticion: NetworkRequest): Promise<NetworkResponse> {
    comprobarDireccion(peticion.url)
    const cuerpo =
      peticion.body === undefined
        ? undefined
        : peticion.bodyEncoding === 'base64'
          ? Buffer.from(peticion.body, 'base64')
          : peticion.body
    const respuesta = await fetch(peticion.url, {
      method: peticion.method ?? 'GET',
      headers: peticion.headers ?? {},
      ...(cuerpo !== undefined ? { body: cuerpo } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(peticion.timeoutMs ?? 15_000)
    })
    if (respuesta.status >= 300 && respuesta.status < 400) {
      throw new ErrorDireccion(
        `El CDE respondió con una redirección (HTTP ${respuesta.status}). Revisa la URL: cópiala tal cual de la página API del Laboratorio.`
      )
    }
    const cabeceras: Record<string, string> = {}
    respuesta.headers.forEach((valor, nombre) => {
      cabeceras[nombre] = valor
    })
    return { status: respuesta.status, headers: cabeceras, body: await respuesta.text(), bodyEncoding: 'utf8', truncated: false }
  }
}
