import type { EstadoTrabajo } from '../../compartido/contrato.js'

/**
 * Traduce las respuestas del servidor de flujos a un estado y un texto propios.
 * Es código puro (sin red) para poder probarlo sin servidor.
 */

const ESTADOS: Record<string, EstadoTrabajo> = {
  queued: 'en-cola',
  in_progress: 'en-marcha',
  suspended: 'esperando-persona',
  completed: 'terminado',
  failed: 'fallido',
  cancelled: 'detenido',
  timed_out: 'agotado'
}

export function estadoDe(valor: unknown): EstadoTrabajo {
  return (typeof valor === 'string' && ESTADOS[valor]) || 'desconocido'
}

export type Consulta = {
  estado: EstadoTrabajo
  /** Texto del resultado (terminado) o explicación (fallido, agotado, esperando). */
  texto: string
}

const MAX_TEXTO = 60_000

function recortar(texto: string, maximo = MAX_TEXTO): string {
  return texto.length > maximo ? `${texto.slice(0, maximo)}\n…(resultado recortado)` : texto
}

/** Convierte el contenido de una salida de componente en texto legible. */
export function contenidoATexto(contenido: unknown): string {
  if (contenido === null || contenido === undefined) return ''
  if (typeof contenido === 'string') return contenido
  if (typeof contenido === 'object' && !Array.isArray(contenido)) {
    const objeto = contenido as Record<string, unknown>
    for (const clave of ['text', 'message', 'content', 'result']) {
      const valor = objeto[clave]
      if (typeof valor === 'string' && valor.trim()) return valor
    }
  }
  try {
    return JSON.stringify(contenido, null, 2)
  } catch {
    return String(contenido)
  }
}

/** Interpreta un cuerpo 2xx de `GET /trabajos/{id}` de la API del CDE (o del POST). */
export function interpretarCuerpo(cuerpo: unknown): Consulta {
  const r = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Record<string, unknown>
  const estado = estadoDe(r.status)

  if (r.object !== 'response') {
    // Respuesta de "trabajo" (aún en curso): no trae resultado.
    return { estado, texto: '' }
  }

  if (estado === 'esperando-persona') {
    const peticion = r.human_request as Record<string, unknown> | undefined
    const pregunta = typeof peticion?.prompt === 'string' ? peticion.prompt : 'El flujo espera una decisión humana.'
    return { estado, texto: `${pregunta}\n(Respóndela en el servidor del Laboratorio de Skill.)` }
  }

  const salida = r.output as Record<string, unknown> | undefined
  let texto = typeof salida?.text === 'string' ? salida.text : ''
  if (!texto) {
    const salidas = r.outputs && typeof r.outputs === 'object' ? Object.values(r.outputs as object) : []
    texto = salidas
      .map((s) => {
        const o = s as Record<string, unknown>
        const nombre = typeof o.display_name === 'string' ? o.display_name : ''
        const contenido = contenidoATexto(o.content)
        return contenido ? (salidas.length > 1 && nombre ? `## ${nombre}\n${contenido}` : contenido) : ''
      })
      .filter(Boolean)
      .join('\n\n')
  }
  const errores = Array.isArray(r.errors)
    ? r.errors
        .map((e) => (e && typeof e === 'object' ? (e as Record<string, unknown>).error : undefined))
        .filter((e): e is string => typeof e === 'string')
    : []
  if (errores.length) {
    texto = [texto, `Errores: ${errores.join(' | ')}`].filter(Boolean).join('\n\n')
  }
  if (!texto && estado === 'terminado') texto = '(El flujo terminó sin devolver texto.)'
  return { estado, texto: recortar(texto) }
}

/** Interpreta un error HTTP de la consulta de estado (el servidor usa 500/408 para fallos del trabajo). */
export function interpretarError(http: number | undefined, codigo: string, mensaje: string): Consulta | undefined {
  if (codigo === 'JOB_FAILED') return { estado: 'fallido', texto: recortar(mensaje || 'El flujo falló.', 4000) }
  if (codigo === 'EXECUTION_TIMEOUT' || http === 408) return { estado: 'agotado', texto: 'El flujo superó el tiempo máximo del servidor.' }
  // JOB_NOT_FOUND lo da el motor; trabajo_no_existe, el CDE (id que no es de un trabajo).
  if (codigo === 'JOB_NOT_FOUND' || codigo === 'trabajo_no_existe') return { estado: 'desconocido', texto: 'El CDE no conoce ese trabajo.' }
  return undefined
}
