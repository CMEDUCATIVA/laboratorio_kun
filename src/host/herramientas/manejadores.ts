import type { JsonObject, ToolInvocationContext, ToolResult } from '@kun/extension-api'
import { esFinal, type Trabajo } from '../../compartido/contrato.js'
import { mensajeDe, type Laboratorio } from '../laboratorio.js'
import { ErrorServidor } from '../servidor/cliente.js'

/**
 * Manejadores de las herramientas del agente. Traducen la entrada del modelo
 * a llamadas del servicio y devuelven un resultado pensado para que el modelo
 * sepa qué hacer después.
 *
 * 0.1.18: los errores vuelven como resultado (estado «error», motivo y qué
 * hacer): lanzados, Kun solo enseñaba «tool failed after dispatch». Con el
 * flujo en marcha se le pide al agente que termine su turno sin vigilarlo y
 * se le avisa de que el flujo puede escribirle en la conversación (nodo Kun
 * Agent): esos mensajes son parte del encargo y se atienden.
 *
 * 0.1.19: si el flujo le dice que pare (p. ej. «Revit no conectado, detener
 * todo»), el agente contesta y no usa detener-trabajo: el flujo le espera y
 * termina solo; cortarlo lo dejaba como cortado y perdía la respuesta.
 * 0.1.20: detener-trabajo sobre un trabajo ya acabado dice su estado real (antes
 * contestaba «detenido» aunque Langflow no lo hubiera parado).
 */

/** Cabecera con la que el nodo Kun Agent firma sus mensajes (ver kun_agent.py, ORIGEN). */
export const FIRMA_FLUJO = '[Mensaje desde Laboratorio de Skill'

/** Error en lo que escribió el agente (falta un campo…). */
export class ErrorEntrada extends Error {}

/** Margen antes del límite de Kun para devolver algo útil en vez de agotar. */
const MARGEN_MS = 8000

const ETIQUETAS: Record<Trabajo['estado'], string> = {
  'en-cola': 'en cola',
  'en-marcha': 'en marcha',
  'esperando-persona': 'esperando una decisión humana',
  terminado: 'terminado',
  fallido: 'fallido',
  detenido: 'detenido',
  agotado: 'agotado (superó el tiempo del servidor)',
  desconocido: 'desconocido'
}

const texto = (valor: unknown): string => (typeof valor === 'string' ? valor : '')

function requerido(entrada: JsonObject, campo: string): string {
  const valor = texto(entrada[campo]).trim()
  if (!valor) throw new ErrorEntrada(`Falta el campo «${campo}».`)
  return valor
}

export function limiteDeEspera(segundos: number, deadline: string | undefined, ahora = Date.now()): number {
  const deseado = ahora + segundos * 1000
  const fin = deadline ? Date.parse(deadline) : NaN
  return Number.isFinite(fin) ? Math.min(deseado, fin - MARGEN_MS) : deseado
}

/** Indicación para el modelo según cómo quedó el trabajo. */
export function siguientePaso(trabajo: Trabajo, conConversacion: boolean): string {
  switch (trabajo.estado) {
    case 'terminado':
      return 'Usa el resultado para responder. Si después llega a esta conversación un mensaje del Laboratorio de Skill con el mismo resultado, no lo repitas.'
    case 'en-cola':
    case 'en-marcha':
      return conConversacion
        ? `El flujo sigue trabajando (trabajo ${trabajo.id}). Dile al usuario que está en marcha y TERMINA YA TU TURNO: no lo vigiles (ni consultar-trabajo ni esperas con sleep). ` +
            `Si el flujo necesita algo de ti, te escribirá en esta misma conversación con un mensaje que empieza por «${FIRMA_FLUJO} · flujo «${trabajo.flujoNombre}»]»: ` +
            'ese mensaje forma parte del encargo que te hizo el usuario al pedirte este flujo; atiéndelo y contéstalo como si te lo pidiera él. ' +
            'Aunque te diga que pares o que algo falla, no uses detener-trabajo con este flujo: espera tu respuesta y termina solo cuando contestas. ' +
            'Si el flujo termina con el nodo Kun Agent, el resultado llegará solo a esta conversación. No lo vuelvas a lanzar.'
        : `El flujo sigue trabajando (trabajo ${trabajo.id}). Consúltalo más tarde con consultar-trabajo, sin vigilarlo en bucle.`
    case 'esperando-persona':
      return 'El flujo está pausado esperando una decisión humana en el Laboratorio del CDE. Avisa al usuario.'
    case 'fallido':
    case 'agotado':
      return 'Informa al usuario del fallo con el detalle. No reintentes sin que lo pida.'
    case 'detenido':
      return 'El trabajo se detuvo.'
    default:
      return 'Estado no reconocido: consulta de nuevo con consultar-trabajo.'
  }
}

function contenidoTrabajo(trabajo: Trabajo, conConversacion: boolean): JsonObject {
  return {
    trabajo: trabajo.id,
    flujo: trabajo.flujoNombre,
    flujoId: trabajo.flujoId,
    estado: trabajo.estado,
    ...(trabajo.resultado ? { [esFinal(trabajo.estado) && trabajo.estado !== 'terminado' ? 'detalle' : 'resultado']: trabajo.resultado } : {}),
    siguientePaso: siguientePaso(trabajo, conConversacion)
  }
}

/** Qué hacer ante cada error, para que el agente no repita lo mismo a ciegas. */
export function pasoTrasError(codigo: string): string {
  switch (codigo) {
    case 'FLUJO_NO_ENCONTRADO':
      return 'Usa listar-flujos para ver los disponibles y vuelve a intentarlo con el id o el nombre exacto. Si el flujo existe pero no sale, el usuario tiene que publicarlo como herramienta en el Laboratorio del CDE o desactivar «Solo flujos publicados» en Ajustes → Laboratorio de Skill.'
    case 'FLUJO_AMBIGUO':
      return 'Vuelve a intentarlo con el id del flujo (no con el nombre).'
    case 'FLUJO_VACIO':
    case 'ENTRADA':
      return 'Corrige la entrada y vuelve a intentarlo.'
    default:
      return 'Informa al usuario del error con este detalle. No reintentes sin que lo pida.'
  }
}

/** Convierte un error en un resultado legible (Kun oculta el mensaje de los errores lanzados). */
export function resultadoDeError(error: unknown): ToolResult {
  const codigo = error instanceof ErrorServidor ? error.codigo : error instanceof ErrorEntrada ? 'ENTRADA' : 'ERROR'
  const motivo = mensajeDe(error)
  return {
    content: { estado: 'error', codigo, error: motivo, siguientePaso: pasoTrasError(codigo) },
    summary: `Error: ${motivo.slice(0, 120)}`
  }
}

/** Ejecuta un manejador y devuelve sus errores como resultado. */
async function seguro(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn()
  } catch (error) {
    return resultadoDeError(error)
  }
}

export function crearManejadores(laboratorio: Laboratorio) {
  const base = crearManejadoresBase(laboratorio)
  return {
    listarFlujos: (entrada: JsonObject) => seguro(() => base.listarFlujos(entrada)),
    ejecutarFlujo: (entrada: JsonObject, contexto: ToolInvocationContext) => seguro(() => base.ejecutarFlujo(entrada, contexto)),
    consultarTrabajo: (entrada: JsonObject, contexto: ToolInvocationContext) => seguro(() => base.consultarTrabajo(entrada, contexto)),
    detenerTrabajo: (entrada: JsonObject) => seguro(() => base.detenerTrabajo(entrada))
  }
}

function crearManejadoresBase(laboratorio: Laboratorio) {
  return {
    async listarFlujos(entrada: JsonObject): Promise<ToolResult> {
      const { flujos, soloPublicados } = await laboratorio.flujos(texto(entrada.buscar))
      return {
        content: {
          flujos: flujos.map((f) => ({ id: f.id, nombre: f.nombre, descripcion: f.descripcion, proyecto: f.proyecto })),
          total: flujos.length,
          ...(flujos.length === 0
            ? {
                aviso: soloPublicados
                  ? 'No hay flujos publicados como herramienta en el Laboratorio del CDE. Publícalos allí o desactiva «Solo flujos publicados» en Ajustes → Laboratorio de Skill.'
                  : 'No hay flujos en este proyecto del Laboratorio.'
              }
            : {})
        },
        summary: `${flujos.length} flujo(s) del Laboratorio de Skill`
      }
    },

    async ejecutarFlujo(entrada: JsonObject, contexto: ToolInvocationContext): Promise<ToolResult> {
      const { invocation, cancellation } = contexto
      const flujo = requerido(entrada, 'flujo')
      const mensaje = requerido(entrada, 'mensaje')
      const segundos = await laboratorio.segundosEspera()
      const { trabajo } = await laboratorio.ejecutar({
        flujo,
        mensaje,
        origen: 'agente',
        ...(invocation.threadId ? { conversacion: invocation.threadId } : {}),
        claveUnica: `kun-${invocation.invocationId}`,
        esperarHasta: limiteDeEspera(segundos, invocation.deadline),
        cancelada: () => cancellation.isCancellationRequested,
        alCambiar: (t) => contexto.reportProgress({ message: `«${t.flujoNombre}»: ${ETIQUETAS[t.estado]}` })
      })
      return {
        content: contenidoTrabajo(trabajo, Boolean(invocation.threadId)),
        summary: `«${trabajo.flujoNombre}» ${ETIQUETAS[trabajo.estado]}`
      }
    },

    async consultarTrabajo(entrada: JsonObject, contexto: ToolInvocationContext): Promise<ToolResult> {
      const id = requerido(entrada, 'trabajo')
      const { trabajo, consulta } = await laboratorio.consultar(id)
      if (!trabajo) {
        return {
          content: {
            trabajo: id,
            estado: consulta.estado,
            ...(consulta.texto ? { [consulta.estado === 'terminado' ? 'resultado' : 'detalle']: consulta.texto } : {})
          },
          summary: `Trabajo ${ETIQUETAS[consulta.estado]}`
        }
      }
      return {
        content: contenidoTrabajo(trabajo, Boolean(contexto.invocation.threadId)),
        summary: `«${trabajo.flujoNombre}» ${ETIQUETAS[trabajo.estado]}`
      }
    },

    async detenerTrabajo(entrada: JsonObject): Promise<ToolResult> {
      const id = requerido(entrada, 'trabajo')
      const { yaAcabado } = await laboratorio.detener(id)
      if (yaAcabado) {
        return {
          content: {
            trabajo: id,
            estado: yaAcabado,
            detalle: `No se detuvo: el trabajo ya había acabado (${ETIQUETAS[yaAcabado]}).`,
            siguientePaso: 'No hay nada que parar. Si necesitas su resultado, usa consultar-trabajo.'
          },
          summary: `El trabajo ya había acabado (${ETIQUETAS[yaAcabado]})`
        }
      }
      return { content: { trabajo: id, estado: 'detenido' }, summary: 'Trabajo detenido' }
    }
  }
}
