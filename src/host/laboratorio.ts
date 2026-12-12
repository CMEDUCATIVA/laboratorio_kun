import type { NetworkApi } from '@kun/extension-api'
import {
  esFinal,
  type EstadoTrabajo,
  type EstadoServidor,
  type Flujo,
  type OrigenTrabajo,
  type Trabajo
} from '../compartido/contrato.js'
import type { Ajustes, FuenteAjustes } from './configuracion/ajustes.js'
import { Catalogo, filtrar } from './flujos/catalogo.js'
import { ClienteServidor } from './servidor/cliente.js'
import { Ejecutor } from './trabajos/ejecutor.js'
import type { Consulta } from './trabajos/interpretar.js'
import type { RegistroTrabajos } from './trabajos/registro.js'

/**
 * Servicio de aplicación: el único punto que usan las herramientas del agente
 * y el panel. Lee los ajustes en cada operación, así un cambio de dirección o
 * de clave se aplica sin reiniciar Kun.
 */

export type PeticionEjecucion = {
  flujo: string
  mensaje: string
  origen: OrigenTrabajo
  conversacion?: string
  claveUnica: string
  /** Momento límite (ms epoch) para esperar el resultado; 0 = no esperar. */
  esperarHasta: number
  cancelada?: () => boolean
  alCambiar?: (trabajo: Trabajo) => void | Promise<void>
}

export type ResultadoEjecucion = { trabajo: Trabajo; flujo: Flujo }

const ahora = () => new Date().toISOString()
const resumenEntrada = (texto: string) => texto.replace(/\s+/g, ' ').trim().slice(0, 160)

export class Laboratorio {
  constructor(
    private readonly red: Pick<NetworkApi, 'fetch'>,
    private readonly ajustes: FuenteAjustes,
    private readonly registro: RegistroTrabajos
  ) {}

  async preparar(): Promise<{ ajustes: Ajustes; cliente: ClienteServidor }> {
    const [ajustes, clave] = await Promise.all([this.ajustes.leer(), this.ajustes.clave()])
    return { ajustes, cliente: new ClienteServidor(this.red, { servidor: ajustes.servidor, clave }) }
  }

  async estadoServidor(): Promise<EstadoServidor> {
    const { cliente } = await this.preparar()
    try {
      const version = await cliente.get<{ version?: unknown; motor?: unknown }>('/estado', 8)
      if (version?.motor === false) {
        return { conectado: false, direccion: cliente.direccion, motivo: 'El CDE responde, pero el motor del Laboratorio no.' }
      }
      return {
        conectado: true,
        direccion: cliente.direccion,
        ...(typeof version?.version === 'string' ? { version: version.version } : {})
      }
    } catch (error) {
      return { conectado: false, direccion: cliente.direccion, motivo: mensajeDe(error) }
    }
  }

  async flujos(buscar = ''): Promise<{ flujos: Flujo[]; soloPublicados: boolean }> {
    const { ajustes, cliente } = await this.preparar()
    const flujos = await new Catalogo(cliente).listar(ajustes.soloPublicados)
    return { flujos: filtrar(flujos, buscar), soloPublicados: ajustes.soloPublicados }
  }

  /** Segundos de espera configurados para las herramientas. */
  async segundosEspera(): Promise<number> {
    return (await this.ajustes.leer()).espera
  }

  async ejecutar(peticion: PeticionEjecucion): Promise<ResultadoEjecucion> {
    const { ajustes, cliente } = await this.preparar()
    const catalogo = new Catalogo(cliente)
    const flujo = await catalogo.resolver(peticion.flujo, ajustes.soloPublicados)
    const kunHooks = await catalogo.kunHooks(flujo.id)
    const mensaje = peticion.mensaje.trim()
    if (!mensaje) throw new Error('Falta el mensaje de entrada para el flujo.')

    const ejecutor = new Ejecutor(cliente)
    const id = await ejecutor.lanzar({
      flujoId: flujo.id,
      mensaje,
      claveUnica: peticion.claveUnica,
      kunHooks,
      ...(peticion.conversacion ? { sesion: peticion.conversacion } : {})
    })
    let trabajo = await this.registro.guardar({
      id,
      flujoId: flujo.id,
      flujoNombre: flujo.nombre,
      origen: peticion.origen,
      ...(peticion.conversacion ? { conversacion: peticion.conversacion } : {}),
      estado: 'en-cola',
      entrada: resumenEntrada(mensaje),
      creado: ahora(),
      actualizado: ahora()
    })
    await peticion.alCambiar?.(trabajo)

    if (peticion.esperarHasta > Date.now()) {
      const consulta = await ejecutor.esperar(id, {
        hasta: peticion.esperarHasta,
        ...(peticion.cancelada ? { cancelada: peticion.cancelada } : {}),
        alCambiar: async (c) => {
          trabajo = (await this.anotar(id, c)) ?? trabajo
          await peticion.alCambiar?.(trabajo)
        }
      })
      trabajo = (await this.anotar(id, consulta)) ?? trabajo
    }
    return { trabajo, flujo }
  }

  /** Consulta el servidor y actualiza el historial. */
  async consultar(id: string): Promise<{ trabajo: Trabajo | undefined; consulta: Consulta }> {
    const { cliente } = await this.preparar()
    const consulta = await new Ejecutor(cliente).consultar(id)
    const trabajo = await this.anotar(id, consulta)
    return { trabajo, consulta }
  }

  /** Para el trabajo. Si ya había acabado, lo dice (estado real) y no lo marca como detenido. */
  async detener(id: string): Promise<{ trabajo: Trabajo | undefined; yaAcabado: EstadoTrabajo | null }> {
    const { cliente } = await this.preparar()
    const yaAcabado = await new Ejecutor(cliente).detener(id)
    const trabajo = await this.registro.actualizar(id, { estado: yaAcabado ?? 'detenido' })
    return { trabajo, yaAcabado }
  }

  /** Quita trabajos del historial del panel (el servidor no se toca). */
  borrarTrabajos(ids: readonly string[]): Promise<{ borrados: number; enCurso: number }> {
    return this.registro.borrar(ids)
  }

  /** Historial reciente; refresca en el servidor los trabajos que siguen abiertos. */
  async trabajos(refrescar: boolean): Promise<Trabajo[]> {
    const lista = await this.registro.lista()
    if (!refrescar) return lista
    const abiertos = lista.filter((t) => !esFinal(t.estado) && t.estado !== 'desconocido').slice(0, 10)
    if (abiertos.length) {
      const { cliente } = await this.preparar()
      const ejecutor = new Ejecutor(cliente)
      await Promise.all(
        abiertos.map(async (t) => {
          try {
            await this.anotar(t.id, await ejecutor.consultar(t.id))
          } catch {
            // servidor apagado o trabajo ilegible: se deja como estaba
          }
        })
      )
    }
    return this.registro.lista()
  }

  async claveConfigurada(): Promise<boolean> {
    return Boolean(await this.ajustes.clave())
  }

  private anotar(id: string, consulta: Consulta): Promise<Trabajo | undefined> {
    return this.registro.actualizar(id, {
      estado: consulta.estado,
      ...(consulta.texto ? { resultado: consulta.texto } : {})
    })
  }
}

export function mensajeDe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
