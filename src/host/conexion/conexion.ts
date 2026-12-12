import type { NetworkApi } from '@kun/extension-api'
import {
  type EstadoConexion,
  type KunLocal,
  type PruebaConexion,
  type RespuestaAccion
} from '../../compartido/contrato.js'
import type { FuenteAjustes } from '../configuracion/ajustes.js'
import { Catalogo } from '../flujos/catalogo.js'
import { ErrorKunLocal, leerKunLocal, normalizarUrlKun, type KunDeEsteEquipo } from '../kun/local.js'
import { ClienteServidor } from '../servidor/cliente.js'

/**
 * Vista «Conexión» del panel.
 *
 * 1. CDE: URL de la API del Laboratorio y token del CDE, con una prueba que dice
 *    quién eres para el CDE, en qué proyecto y cuántos flujos ves.
 * 2. Este Kun: URL y token de Kun (en Ajustes, rellenados con los de este Kun
 *    desde runtime.json). Los usa el puente en tiempo real para hacer en este
 *    Kun lo que piden los nodos Kun del Laboratorio. Nunca salen de este equipo.
 *
 * Todos los datos se escriben en Ajustes de Kun; aquí solo se leen.
 */

type KunObjetivo = KunDeEsteEquipo & { origen: 'ajustes' | 'este-equipo' }

const DONDE = 'Ajustes → Extensions → Laboratorio de Skill'

type Red = Pick<NetworkApi, 'fetch'>

/** Respuesta de `GET /estado` de la API del CDE (solo lo que se usa). */
type EstadoCDE = { proyecto?: unknown; nombre?: unknown; usuario?: unknown; nivel?: unknown; motor?: unknown }

const texto = (v: unknown): string => (typeof v === 'string' ? v : '')

const mensajeDe = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export class Conexion {
  constructor(
    private readonly red: Red,
    private readonly ajustes: FuenteAjustes,
    private readonly leerKun: () => Promise<KunDeEsteEquipo> = () => leerKunLocal()
  ) {}

  private async cliente(): Promise<ClienteServidor> {
    const [{ servidor }, clave] = await Promise.all([this.ajustes.leer(), this.ajustes.clave()])
    return new ClienteServidor(this.red, { servidor, clave })
  }

  /**
   * Copia en Ajustes la URL y el token de este Kun (ver `rellenarKun`). Si no
   * hay Kun en este equipo, no hace nada.
   */
  async sincronizarKun(): Promise<boolean> {
    let local: KunDeEsteEquipo
    try {
      local = await this.leerKun()
    } catch {
      return false
    }
    return this.ajustes.rellenarKun(local).catch(() => false)
  }

  async estado(): Promise<EstadoConexion> {
    await this.sincronizarKun()
    const [{ servidor }, clave] = await Promise.all([this.ajustes.leer(), this.ajustes.clave()])
    let kun: KunLocal
    try {
      const objetivo = await this.kunObjetivo()
      kun = { detectado: true, url: objetivo.url, origen: objetivo.origen }
    } catch (error) {
      kun = { detectado: false, motivo: mensajeDe(error) }
    }
    return { servidor, claveConfigurada: Boolean(clave), kun }
  }

  /** Comprueba URL y token: quién eres para el CDE, en qué proyecto y cuántos flujos ves. */
  async probar(): Promise<PruebaConexion> {
    const cliente = await this.cliente()
    if (!(await this.ajustes.clave())) {
      return { ok: false, mensaje: `Falta el token del CDE. Genéralo en la página «API» del Laboratorio y escríbelo en ${DONDE}.` }
    }
    let estado: EstadoCDE
    try {
      estado = (await cliente.get<EstadoCDE>('/estado', 10)) ?? {}
    } catch (error) {
      return { ok: false, mensaje: mensajeDe(error) }
    }
    const usuario = texto(estado.usuario)
    const proyecto = texto(estado.nombre) || texto(estado.proyecto)
    if (estado.motor === false) {
      return { ok: false, mensaje: `Conectado al CDE${usuario ? ` como ${usuario}` : ''}, pero el motor del Laboratorio no responde ahora mismo.` }
    }
    let flujos = 0
    let herramientas = 0
    try {
      const todos = await new Catalogo(cliente).listar(false)
      flujos = todos.length
      herramientas = todos.filter((f) => f.publicado).length
    } catch (error) {
      return { ok: false, mensaje: `Conectado como ${usuario || '?'}, pero no se pudieron leer los flujos: ${mensajeDe(error)}` }
    }
    const partes = [
      `Conectado${usuario ? ` como ${usuario}` : ''}${proyecto ? ` al proyecto «${proyecto}»` : ''}`,
      `${flujos} ${flujos === 1 ? 'flujo' : 'flujos'}`,
      `${herramientas} como herramienta`
    ]
    return { ok: true, mensaje: `${partes.join(' · ')}.`, ...(usuario ? { usuario } : {}), flujos, herramientas, servidorAbierto: false }
  }

  /** URL y token del Kun de este equipo, para el puente en tiempo real (puente/puente.ts). Nunca van al panel. */
  async kunParaPuente(): Promise<{ url: string; token: string }> {
    const { url, token } = await this.kunObjetivo()
    return { url, token }
  }

  /** URL y token de Kun: los de Ajustes si se escribieron; lo que falte, de runtime.json. */
  private async kunObjetivo(): Promise<KunObjetivo> {
    const manual = await this.ajustes.kunManual()
    let local: KunDeEsteEquipo | undefined
    let fallo = ''
    try {
      local = await this.leerKun()
    } catch (error) {
      fallo = error instanceof Error ? error.message : String(error)
    }
    const url = manual.url || local?.url || ''
    const token = manual.token || local?.token || ''
    if (!url || !token) {
      throw new ErrorKunLocal(`${fallo || 'Falta la URL o el token de Kun.'} Escribe «URL de Kun para el laboratorio» y «Token de Kun» en ${DONDE}.`)
    }
    const normal = normalizarUrlKun(url)
    // «este equipo» mientras coincida con runtime.json; si se cambió a mano, «Ajustes».
    const origen = local && normal === local.url && token === local.token ? 'este-equipo' : 'ajustes'
    return { url: normal, token, origen }
  }

  /**
   * Desde la 0.1.22 no hay alta: con la URL y el token del CDE en Ajustes, la
   * extensión conecta este Kun al Laboratorio en tiempo real (puente/puente.ts) y
   * los nodos Kun le hablan por ahí. Aquí solo se explica.
   */
  async registrarKun(): Promise<RespuestaAccion> {
    await this.sincronizarKun()
    try {
      const { url } = await this.kunObjetivo()
      return {
        ok: true,
        mensaje: `No hay que dar de alta nada: con la URL y el token del CDE en ${DONDE}, este Kun (${url}) queda conectado al Laboratorio en tiempo real y los nodos Kun Agent y Kun Hook le hablan por ahí.`
      }
    } catch (error) {
      return { ok: false, mensaje: mensajeDe(error) }
    }
  }
}
