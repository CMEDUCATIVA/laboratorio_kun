import { esFinal, type EstadoTrabajo } from '../../compartido/contrato.js'
import { ErrorServidor, type ClienteServidor } from '../servidor/cliente.js'
import { estadoDe, interpretarCuerpo, interpretarError, type Consulta } from './interpretar.js'

/**
 * Lanza flujos en segundo plano y consulta, espera o detiene sus trabajos.
 *
 * Un flujo puede tardar mucho más que el límite de una herramienta de Kun
 * (60 s), así que siempre se lanza en segundo plano y luego se espera un rato
 * acotado. La conversación de Kun viaja como `session_id`: el nodo Kun Agent
 * del final del flujo la usa para responder en la misma conversación.
 */

export type Lanzamiento = {
  flujoId: string
  mensaje: string
  sesion?: string
  claveUnica: string
  /** Nodos Kun Hook del flujo: reciben el mensaje y la conversación directamente. */
  kunHooks?: string[]
}

export type Espera = {
  /** Momento límite (ms epoch) para dejar de esperar. */
  hasta: number
  cada?: number
  cancelada?: () => boolean
  alCambiar?: (consulta: Consulta) => void | Promise<void>
}

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms))

export class Ejecutor {
  constructor(private readonly cliente: ClienteServidor) {}

  /** Lanza el flujo y devuelve el id del trabajo. */
  async lanzar(peticion: Lanzamiento): Promise<string> {
    // El CDE añade flow_id y mode: 'background' antes de pasarlo al motor.
    const cuerpo: Record<string, unknown> = {
      input_value: peticion.mensaje,
      idempotency_key: peticion.claveUnica.slice(0, 200)
    }
    if (peticion.sesion) cuerpo.session_id = peticion.sesion
    if (peticion.kunHooks?.length) {
      // El Kun Hook es el inicio del flujo: se le escribe lo que pidió Kun y desde qué conversación.
      cuerpo.tweaks = Object.fromEntries(
        peticion.kunHooks.map((id) => [id, { peticion: peticion.mensaje, conversacion_kun: peticion.sesion ?? '' }])
      )
    }
    const respuesta = await this.cliente.post<Record<string, unknown>>(`/flujos/${encodeURIComponent(peticion.flujoId)}/trabajos`, cuerpo)
    const id = respuesta?.job_id
    if (typeof id !== 'string' || !id) {
      throw new ErrorServidor('El servidor aceptó el flujo pero no devolvió un id de trabajo.', 'SIN_TRABAJO')
    }
    return id
  }

  async consultar(trabajo: string): Promise<Consulta> {
    try {
      const cuerpo = await this.cliente.get<unknown>(`/trabajos/${encodeURIComponent(trabajo)}`, 20)
      return interpretarCuerpo(cuerpo)
    } catch (error) {
      if (error instanceof ErrorServidor) {
        const traducida = interpretarError(error.http, error.codigo, error.message)
        if (traducida) return traducida
      }
      throw error
    }
  }

  /** Consulta cada `cada` ms hasta que el trabajo acabe, se cancele o llegue `hasta`. */
  async esperar(trabajo: string, opciones: Espera): Promise<Consulta> {
    const cada = opciones.cada ?? 2000
    let ultima: Consulta = { estado: 'en-cola', texto: '' }
    for (;;) {
      const consulta = await this.consultar(trabajo)
      if (consulta.estado !== ultima.estado) await opciones.alCambiar?.(consulta)
      ultima = consulta
      if (esFinal(consulta.estado) || consulta.estado === 'esperando-persona') return consulta
      if (opciones.cancelada?.()) return consulta
      const queda = opciones.hasta - Date.now()
      if (queda <= cada) return consulta
      await dormir(cada)
    }
  }

  /**
   * Pide parar el trabajo. Devuelve el estado en que ya había acabado si acabó
   * antes (Langflow responde 200 «already finished (completed)» y no lo cambia),
   * o null si se ha parado.
   */
  async detener(trabajo: string): Promise<EstadoTrabajo | null> {
    const r = await this.cliente.post<{ message?: unknown }>(`/trabajos/${encodeURIComponent(trabajo)}/detener`, {}, 20)
    const ya = /already finished \((\w+)\)/.exec(String(r?.message ?? ''))
    return ya ? estadoDe(ya[1]) : null
  }
}
