import { createHash } from 'node:crypto'
import type { ConfigurationApi, ScopedStorageApi } from '@kun/extension-api'

/**
 * Ajustes de la extensión: todo vive en Ajustes de Kun → Extensions, en dos
 * bloques (secciones de kun-extension.json):
 *
 *   `kun`       arriba: URL y token de Kun.
 *   `conexion`  abajo, «Laboratorio de Skill»: URL de la API del CDE, token del CDE, espera y
 *               solo publicados. Conserva el id de la 0.1.14 para no perder lo
 *               que ya estaba escrito.
 *
 * Es el único sitio donde se escriben; el panel solo los lee. El token del CDE y
 * el token de Kun usan nombres internos neutros (`acceso`, `kunAcceso`) porque
 * Kun no dibuja ni guarda ajustes cuyo nombre parezca una credencial. Decisión
 * del usuario: se ven y se guardan en claro en Ajustes.
 */

export const SECCION_KUN = 'kun'
export const SECCION_LABORATORIO = 'conexion'
/** Sin URL por defecto: cada cliente pone la de su propio CDE. */
export const SERVIDOR_POR_DEFECTO = ''

/** Nombres internos de los ajustes (los títulos visibles están en el manifiesto). */
export const CLAVES = {
  servidor: 'servidor',
  clave: 'acceso',
  kunUrl: 'kunDireccion',
  kunToken: 'kunAcceso',
  espera: 'espera',
  soloPublicados: 'soloPublicados'
} as const

type Clave = (typeof CLAVES)[keyof typeof CLAVES]

const DE_KUN: ReadonlySet<string> = new Set([CLAVES.kunUrl, CLAVES.kunToken])

/** Bloque de Ajustes al que pertenece cada ajuste. */
export const seccionDe = (clave: Clave): string => (DE_KUN.has(clave) ? SECCION_KUN : SECCION_LABORATORIO)

/** Donde guardaba la clave la 0.1.8: se mueve una vez a Ajustes y se borra. */
const CLAVE_ALMACEN_ANTIGUA = 'clave-acceso'

/** Lo último que la extensión escribió sola en URL y token de Kun (el token, solo como huella). */
const AUTORRELLENO = 'kun-autorrelleno'
type Autorrelleno = { url: string; huella: string }

const huella = (valor: string): string => createHash('sha256').update(valor).digest('hex')

const ESPERA_MIN = 5
const ESPERA_MAX = 50
const ESPERA_POR_DEFECTO = 40

export type Ajustes = {
  /** Dirección base normalizada, sin barra final. */
  servidor: string
  /** Segundos que una herramienta espera el resultado antes de devolver "en marcha". */
  espera: number
  soloPublicados: boolean
}

/** URL y token de Kun escritos a mano en Ajustes (vacíos: los de este Kun). */
export type KunManual = { url: string; token: string }

/**
 * URL base de la API del Laboratorio en el CDE: `https://<cde>/projects/<proyecto>/laboratorio/api`.
 * Vale pegar cualquier dirección del Laboratorio de ese proyecto (la de la
 * página «API», la de un flujo…): se reduce a la base de la API.
 */
export function normalizarServidor(valor: unknown): string {
  const texto = typeof valor === 'string' ? valor.trim().replace(/[?#].*$/, '') : ''
  if (!texto) return SERVIDOR_POR_DEFECTO
  // Otro protocolo (ftp://…) se deja tal cual: «Probar» dirá que no es válido.
  const conProtocolo = /^[a-z][a-z0-9+.-]*:\/\//i.test(texto) ? texto : `https://${texto}`
  const base = conProtocolo.replace(/\/+$/, '')
  const laboratorio = /^(.*\/projects\/[^/]+\/laboratorio)(?:\/.*)?$/i.exec(base)
  return laboratorio ? `${laboratorio[1]}/api` : base
}

export function normalizarEspera(valor: unknown): number {
  const numero = typeof valor === 'number' && Number.isFinite(valor) ? valor : ESPERA_POR_DEFECTO
  return Math.min(ESPERA_MAX, Math.max(ESPERA_MIN, Math.round(numero)))
}

const texto = (valor: unknown): string => (typeof valor === 'string' ? valor.trim() : '')

export class FuenteAjustes {
  constructor(
    private readonly configuracion: ConfigurationApi,
    private readonly almacen: ScopedStorageApi
  ) {}

  private leerUno(clave: Clave): Promise<unknown> {
    return this.configuracion.get(seccionDe(clave), clave).catch(() => undefined)
  }

  async leer(): Promise<Ajustes> {
    const [servidor, espera, soloPublicados] = await Promise.all([
      this.leerUno(CLAVES.servidor),
      this.leerUno(CLAVES.espera),
      this.leerUno(CLAVES.soloPublicados)
    ])
    return {
      servidor: normalizarServidor(servidor),
      espera: normalizarEspera(espera),
      soloPublicados: typeof soloPublicados === 'boolean' ? soloPublicados : true
    }
  }

  /** Token del CDE. Solo sale de aquí hacia la cabecera HTTP. */
  async clave(): Promise<string> {
    const actual = texto(await this.leerUno(CLAVES.clave))
    if (actual) return actual
    // Una sola vez: la clave que guardó la 0.1.8 en el almacén pasa a Ajustes.
    const antigua = texto(await this.almacen.get(CLAVE_ALMACEN_ANTIGUA).catch(() => undefined))
    if (!antigua) return ''
    try {
      await this.configuracion.update(seccionDe(CLAVES.clave), CLAVES.clave, antigua)
      await this.almacen.delete(CLAVE_ALMACEN_ANTIGUA)
    } catch {
      // si Ajustes no se deja escribir, se sigue usando la antigua
    }
    return antigua
  }

  async guardarClave(clave: string): Promise<void> {
    await this.configuracion.update(seccionDe(CLAVES.clave), CLAVES.clave, clave.trim())
  }

  /**
   * Rellena «URL de Kun para el laboratorio» y «Token de Kun» con los de este
   * Kun. Un campo se escribe si está vacío o si sigue con lo que la extensión
   * puso la última vez (así sigue a Kun si cambia de puerto o de token). Si el
   * usuario lo cambió a mano, se respeta. Devuelve si cambió algo.
   */
  async rellenarKun(kun: { url: string; token: string }): Promise<boolean> {
    const [actual, previoBruto] = await Promise.all([
      this.kunManual(),
      this.almacen.get(AUTORRELLENO).catch(() => undefined)
    ])
    const previo = (previoBruto && typeof previoBruto === 'object' && !Array.isArray(previoBruto)
      ? previoBruto
      : {}) as Partial<Autorrelleno>
    const nuevo: Autorrelleno = { url: kun.url, huella: huella(kun.token) }
    let cambio = false
    if (actual.url !== kun.url && (!actual.url || actual.url === previo.url)) {
      await this.configuracion.update(seccionDe(CLAVES.kunUrl), CLAVES.kunUrl, kun.url)
      cambio = true
    }
    if (
      (!actual.token || huella(actual.token) === previo.huella) &&
      (!actual.token || huella(actual.token) !== nuevo.huella)
    ) {
      await this.configuracion.update(seccionDe(CLAVES.kunToken), CLAVES.kunToken, kun.token)
      cambio = true
    }
    if (previo.url !== nuevo.url || previo.huella !== nuevo.huella) await this.almacen.set(AUTORRELLENO, nuevo)
    return cambio
  }

  async kunManual(): Promise<KunManual> {
    const [url, token] = await Promise.all([this.leerUno(CLAVES.kunUrl), this.leerUno(CLAVES.kunToken)])
    return { url: texto(url), token: texto(token) }
  }
}
