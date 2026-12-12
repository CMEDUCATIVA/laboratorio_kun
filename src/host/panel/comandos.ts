import { spawn } from 'node:child_process'
import type { JsonValue } from '@kun/extension-api'
import type {
  EstadoConexion,
  PeticionBorrar,
  PeticionEjecutar,
  PeticionTrabajo,
  PruebaConexion,
  RespuestaAccion,
  ResumenPanel
} from '../../compartido/contrato.js'
import type { Conexion } from '../conexion/conexion.js'
import { mensajeDe, type Laboratorio } from '../laboratorio.js'

/**
 * Comandos que invoca el panel (webview). El panel no tiene red: todo pasa
 * por aquí. Nunca se devuelve la clave, solo si está configurada.
 */

const campo = (args: JsonValue | undefined, nombre: string): string => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  const valor = (args as Record<string, JsonValue>)[nombre]
  return typeof valor === 'string' ? valor : ''
}

const json = <T>(valor: T) => valor as unknown as JsonValue

export function crearComandos(laboratorio: Laboratorio, avisar: () => void, tiempoReal: () => boolean = () => false) {
  return {
    async estado(): Promise<JsonValue> {
      const estadoServidor = await laboratorio.estadoServidor()
      const servidor = estadoServidor.conectado ? { ...estadoServidor, tiempoReal: tiempoReal() } : estadoServidor
      const [claveConfigurada, trabajos] = await Promise.all([
        laboratorio.claveConfigurada(),
        laboratorio.trabajos(servidor.conectado)
      ])
      let flujos: ResumenPanel['flujos'] = []
      let soloPublicados = true
      if (servidor.conectado) {
        try {
          ;({ flujos, soloPublicados } = await laboratorio.flujos())
        } catch (error) {
          const resumen: ResumenPanel = {
            servidor: { conectado: false, direccion: servidor.direccion, motivo: mensajeDe(error) },
            claveConfigurada,
            soloPublicados,
            flujos,
            trabajos
          }
          return json(resumen)
        }
      }
      const resumen: ResumenPanel = { servidor, claveConfigurada, soloPublicados, flujos, trabajos }
      return json(resumen)
    },

    async ejecutar(args: JsonValue | undefined): Promise<JsonValue> {
      const peticion: PeticionEjecutar = { flujo: campo(args, 'flujo'), mensaje: campo(args, 'mensaje') }
      try {
        const { trabajo } = await laboratorio.ejecutar({
          ...peticion,
          origen: 'panel',
          claveUnica: `panel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          esperarHasta: 0
        })
        avisar()
        return json<RespuestaAccion>({ ok: true, mensaje: `«${trabajo.flujoNombre}» lanzado.`, trabajo })
      } catch (error) {
        return json<RespuestaAccion>({ ok: false, mensaje: mensajeDe(error) })
      }
    },

    async consultar(args: JsonValue | undefined): Promise<JsonValue> {
      const peticion: PeticionTrabajo = { trabajo: campo(args, 'trabajo') }
      try {
        const { trabajo, consulta } = await laboratorio.consultar(peticion.trabajo)
        return json<RespuestaAccion>({ ok: true, mensaje: consulta.estado, ...(trabajo ? { trabajo } : {}) })
      } catch (error) {
        return json<RespuestaAccion>({ ok: false, mensaje: mensajeDe(error) })
      }
    },

    async detener(args: JsonValue | undefined): Promise<JsonValue> {
      const peticion: PeticionTrabajo = { trabajo: campo(args, 'trabajo') }
      try {
        const { trabajo, yaAcabado } = await laboratorio.detener(peticion.trabajo)
        avisar()
        const mensaje = yaAcabado ? 'No se detuvo: el trabajo ya había acabado.' : 'Trabajo detenido.'
        return json<RespuestaAccion>({ ok: true, mensaje, ...(trabajo ? { trabajo } : {}) })
      } catch (error) {
        return json<RespuestaAccion>({ ok: false, mensaje: mensajeDe(error) })
      }
    },

    async borrarTrabajos(args: JsonValue | undefined): Promise<JsonValue> {
      const lista =
        args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, JsonValue>).trabajos : undefined
      const peticion: PeticionBorrar = {
        trabajos: (Array.isArray(lista) ? lista : []).filter((v): v is string => typeof v === 'string').slice(0, 200)
      }
      if (!peticion.trabajos.length) return json<RespuestaAccion>({ ok: false, mensaje: 'No hay trabajos seleccionados.' })
      try {
        const { borrados, enCurso } = await laboratorio.borrarTrabajos(peticion.trabajos)
        avisar()
        const partes = [borrados === 1 ? 'Borrado 1 trabajo del historial.' : `Borrados ${borrados} trabajos del historial.`]
        if (enCurso) partes.push(`${enCurso} ${enCurso === 1 ? 'sigue' : 'siguen'} en curso y no se ${enCurso === 1 ? 'borró' : 'borraron'}: detenlos antes.`)
        return json<RespuestaAccion>({ ok: borrados > 0, mensaje: partes.join(' ') })
      } catch (error) {
        return json<RespuestaAccion>({ ok: false, mensaje: mensajeDe(error) })
      }
    },

    async abrirServidor(): Promise<JsonValue> {
      const { cliente } = await laboratorio.preparar()
      // La API vive en …/laboratorio/api: se abre el Laboratorio del proyecto.
      const pagina = cliente.direccion.replace(/\/api$/, '')
      if (!pagina) return json<RespuestaAccion>({ ok: false, mensaje: 'Falta la URL de la API del CDE en Ajustes → Extensions → Laboratorio de Skill.' })
      const ok = await abrirEnNavegador(pagina)
      return json<RespuestaAccion>({
        ok,
        mensaje: ok ? 'Abriendo el Laboratorio del CDE en el navegador.' : `Ábrelo a mano: ${pagina}`
      })
    }
  }
}

/**
 * Comandos de la vista «Conexión». Los datos se escriben en Ajustes de Kun; aquí
 * solo se prueban y se registran. Nunca devuelven la clave ni el token de Kun.
 */
export function crearComandosConexion(conexion: Conexion) {
  return {
    async estado(): Promise<JsonValue> {
      return json<EstadoConexion>(await conexion.estado())
    },

    async probar(): Promise<JsonValue> {
      return json<PruebaConexion>(await conexion.probar())
    },

    async registrarKun(): Promise<JsonValue> {
      return json<RespuestaAccion>(await conexion.registrarKun())
    }
  }
}

/** Abre una dirección http(s) en el navegador del sistema, sin shell. */
export function abrirEnNavegador(direccion: string): Promise<boolean> {
  let url: URL
  try {
    url = new URL(direccion)
  } catch {
    return Promise.resolve(false)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return Promise.resolve(false)
  const destino = url.toString()
  const [programa, argumentos] =
    process.platform === 'win32'
      ? [`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\rundll32.exe`, ['url.dll,FileProtocolHandler', destino]]
      : process.platform === 'darwin'
        ? ['/usr/bin/open', [destino]]
        : ['xdg-open', [destino]]
  return new Promise((resolver) => {
    try {
      const hijo = spawn(programa, argumentos, { detached: true, stdio: 'ignore', windowsHide: true })
      hijo.once('error', () => resolver(false))
      hijo.once('spawn', () => {
        hijo.unref()
        resolver(true)
      })
    } catch {
      resolver(false)
    }
  })
}
