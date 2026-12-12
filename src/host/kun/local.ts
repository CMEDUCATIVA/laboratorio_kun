import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * El Kun de este equipo, tal como lo publica él mismo en
 * `~/.kun/data/runtime.json` (`baseUrl` y `runtimeToken`).
 *
 * Se lee en cada uso: si Kun cambia de puerto o de token, el siguiente
 * «Registrar» ya usa los nuevos. El token solo sale de aquí hacia el servidor
 * del laboratorio, nunca hacia el panel, los avisos o los errores.
 */

export type KunDeEsteEquipo = { url: string; token: string }

export type LectorArchivo = (ruta: string) => Promise<string>

export const RUTA_RUNTIME = join(homedir(), '.kun', 'data', 'runtime.json')

export class ErrorKunLocal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ErrorKunLocal'
  }
}

/** Dirección base de Kun sin barra final, o un error legible. */
export function normalizarUrlKun(valor: string): string {
  const texto = valor.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(texto)
  } catch {
    throw new ErrorKunLocal('Escribe la URL de Kun, por ejemplo http://127.0.0.1:18899')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    throw new ErrorKunLocal('La URL de Kun debe empezar por http:// o https://')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ErrorKunLocal('La URL de Kun no puede llevar usuario, contraseña, «?» ni «#».')
  }
  return texto
}

export async function leerKunLocal(
  leer: LectorArchivo = (ruta) => readFile(ruta, 'utf8'),
  ruta = RUTA_RUNTIME
): Promise<KunDeEsteEquipo> {
  let texto: string
  try {
    texto = await leer(ruta)
  } catch {
    throw new ErrorKunLocal('No encuentro el Kun de este equipo (falta ~/.kun/data/runtime.json). ¿Está abierto?')
  }
  let datos: Record<string, unknown>
  try {
    const bruto = JSON.parse(texto) as unknown
    datos = bruto && typeof bruto === 'object' && !Array.isArray(bruto) ? (bruto as Record<string, unknown>) : {}
  } catch {
    throw new ErrorKunLocal('El runtime.json de Kun no se puede leer. Reinicia Kun.')
  }
  const base = typeof datos.baseUrl === 'string' ? datos.baseUrl : ''
  const token = typeof datos.runtimeToken === 'string' ? datos.runtimeToken.trim() : ''
  if (!base) throw new ErrorKunLocal('El runtime.json de Kun no trae la URL. Reinicia Kun.')
  if (!token) throw new ErrorKunLocal('El runtime.json de Kun no trae el token. Reinicia Kun.')
  return { url: normalizarUrlKun(base), token }
}
