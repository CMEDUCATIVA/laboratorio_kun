/**
 * Contrato entre el código Node de la extensión (host) y el panel (webview).
 *
 * Solo tipos y constantes sin dependencias: lo importan los dos lados.
 * Todo lo que cruza esta frontera es JSON plano y nunca incluye la clave de
 * acceso al servidor.
 */

/** Ids de los comandos que el panel invoca en el host. */
export const COMANDOS = {
  estado: 'panel-estado',
  ejecutar: 'panel-ejecutar',
  consultar: 'panel-consultar',
  detener: 'panel-detener',
  abrirServidor: 'panel-abrir-servidor',
  conexion: 'panel-conexion',
  probarConexion: 'panel-probar-conexion',
  registrarKun: 'panel-registrar-kun',
  borrarTrabajos: 'panel-borrar-trabajos'
} as const

/** Cuántos elementos muestra cada lista del panel de una vez («Mostrar más»). */
export const TANDA = 10

/**
 * Los `cuantos` primeros de la lista y, además, los que `siempre` pide ver
 * aunque estén más abajo (un trabajo en curso, la tarjeta abierta). Respeta el
 * orden original. `quedan` es lo que «Mostrar más» aún puede enseñar.
 */
export function recortar<T>(
  lista: readonly T[],
  cuantos: number,
  siempre: (elemento: T) => boolean = () => false
): { visibles: T[]; quedan: number } {
  const visibles = lista.filter((elemento, i) => i < cuantos || siempre(elemento))
  return { visibles, quedan: lista.length - visibles.length }
}

/** Un trabajo se puede borrar del historial si ya no está en curso. */
export function sePuedeBorrar(trabajo: Pick<Trabajo, 'estado'>): boolean {
  return esFinal(trabajo.estado) || trabajo.estado === 'desconocido'
}

/** Argumentos de `panel-borrar-trabajos`. */
export type PeticionBorrar = { trabajos: string[] }

/** Canal por el que el host avisa al panel de que algo cambió. */
export const CANAL_AVISOS = 'laboratorio-skill'

/** Estado normalizado de un trabajo (independiente del servidor). */
export type EstadoTrabajo =
  | 'en-cola'
  | 'en-marcha'
  | 'esperando-persona'
  | 'terminado'
  | 'fallido'
  | 'detenido'
  | 'agotado'
  | 'desconocido'

export const ESTADOS_FINALES: readonly EstadoTrabajo[] = ['terminado', 'fallido', 'detenido', 'agotado']

export function esFinal(estado: EstadoTrabajo): boolean {
  return ESTADOS_FINALES.includes(estado)
}

/**
 * Trabajos que seguían abiertos en `antes` y ya terminaron en `ahora`: el
 * panel avisa de ellos (el resultado queda en «Trabajos recientes» y el
 * agente puede pedirlo con consultar-trabajo).
 */
export function terminadosDesde(antes: readonly Trabajo[], ahora: readonly Trabajo[]): Trabajo[] {
  const abiertos = new Set(antes.filter((t) => !esFinal(t.estado)).map((t) => t.id))
  return ahora.filter((t) => abiertos.has(t.id) && esFinal(t.estado))
}

export type Flujo = {
  id: string
  nombre: string
  descripcion: string
  proyecto: string
  publicado: boolean
}

/** Origen de un trabajo: lanzado por el agente en una conversación o desde el panel. */
export type OrigenTrabajo = 'agente' | 'panel'

export type Trabajo = {
  id: string
  flujoId: string
  flujoNombre: string
  origen: OrigenTrabajo
  /** Conversación de Kun que lo lanzó (si la hay). */
  conversacion?: string
  estado: EstadoTrabajo
  /** Primeras líneas de la entrada, para reconocerlo en el panel. */
  entrada: string
  /** Resultado (recortado) cuando terminó, o el motivo del fallo. */
  resultado?: string
  creado: string
  actualizado: string
}

/** El motivo de un trabajo que no terminó bien, sin la parte técnica («Job … has failed execution.»). */
export function motivoVisible(trabajo: Pick<Trabajo, 'estado' | 'resultado'>): string {
  if ((trabajo.estado !== 'fallido' && trabajo.estado !== 'agotado') || !trabajo.resultado) return ''
  const texto = trabajo.resultado.trim()
  const corte = texto.indexOf('Motivo: ')
  return (corte >= 0 ? texto.slice(corte + 'Motivo: '.length) : texto).trim()
}

export type EstadoServidor =
  | { conectado: true; direccion: string; version?: string }
  | { conectado: false; direccion: string; motivo: string }

/** Respuesta de `panel-estado`. */
export type ResumenPanel = {
  servidor: EstadoServidor
  claveConfigurada: boolean
  soloPublicados: boolean
  flujos: Flujo[]
  trabajos: Trabajo[]
}

/** Argumentos de `panel-ejecutar`. */
export type PeticionEjecutar = { flujo: string; mensaje: string }

/** Argumentos de `panel-consultar` y `panel-detener`. */
export type PeticionTrabajo = { trabajo: string }

export type RespuestaAccion = { ok: boolean; mensaje: string; trabajo?: Trabajo }

// ---------- Vista «Conexión» ----------

/** Nombre de la conexión de Kun en el servidor: handle `kun/kun`, el que eligen Kun Agent y Kun Hook. */
export const CONEXION_KUN = 'kun'

/** La conexión «Kun» registrada en el servidor (nunca lleva el token). */
export type RegistroKun = {
  url: string
  propietario: 'usuario' | 'instancia'
  estado: string
  salud: string
}

/** El Kun que se registra: el de Ajustes si se escribió, si no el de runtime.json (nunca lleva el token). */
export type KunLocal =
  | { detectado: true; url: string; origen: 'ajustes' | 'este-equipo' }
  | { detectado: false; motivo: string }

/** Respuesta de `panel-conexion`. */
export type EstadoConexion = {
  servidor: string
  claveConfigurada: boolean
  kun: KunLocal
  /** Sin registro: `undefined`. No se pudo consultar el servidor: `null`. */
  registro?: RegistroKun | null
}

/** Respuesta de `panel-probar-conexion`. */
export type PruebaConexion = RespuestaAccion & {
  usuario?: string
  flujos?: number
  herramientas?: number
  /** El servidor responde aunque no se le mande clave (inicio de sesión automático). */
  servidorAbierto?: boolean
}

