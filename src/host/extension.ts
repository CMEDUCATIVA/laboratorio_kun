import type { ExtensionContext } from '@kun/extension-api'
import { CANAL_AVISOS, COMANDOS, esFinal } from '../compartido/contrato.js'
import { Conexion } from './conexion/conexion.js'
import { FuenteAjustes } from './configuracion/ajustes.js'
import { HERRAMIENTAS, consultarTrabajo, detenerTrabajo, ejecutarFlujo, listarFlujos } from './herramientas/declaraciones.js'
import { crearManejadores } from './herramientas/manejadores.js'
import { Laboratorio } from './laboratorio.js'
import { crearComandos, crearComandosConexion } from './panel/comandos.js'
import { Puente } from './puente/puente.js'
import { redNode } from './servidor/red-node.js'
import { RegistroTrabajos } from './trabajos/registro.js'

/**
 * Raíz de composición de la extensión «Laboratorio de Skill».
 *
 *   configuracion/  Ajustes de Kun (único sitio donde se escriben los datos)
 *   conexion/       relleno de URL y token de Kun; probar la conexión con el CDE
 *   kun/            el Kun de este equipo (runtime.json)
 *   puente/         WebSocket con el CDE (Action Cable): los nodos Kun del Laboratorio hablan con este Kun
 *   servidor/       cliente HTTP de la API del CDE (fetch de Node, ver red-node.ts)
 *   flujos/         catálogo de flujos
 *   trabajos/       lanzar, esperar, consultar, detener + historial
 *   herramientas/   lo que ve el agente de Kun
 *   panel/          comandos del panel lateral
 */
export async function activate(context: ExtensionContext): Promise<void> {
  const ajustes = new FuenteAjustes(context.configuration, context.storage.global)
  // Cada cliente pone la URL de su CDE: va por el fetch de Node (red-node.ts),
  // porque la red de Kun solo admite los hosts fijados en el manifiesto.
  const laboratorio = new Laboratorio(redNode, ajustes, new RegistroTrabajos(context.storage.global))
  const conexion = new Conexion(redNode, ajustes)
  // URL y token de Kun aparecen ya escritos en Ajustes (y siguen a Kun si cambian).
  void conexion.sincronizarKun()

  /** Pide al panel (si está abierto) que se actualice. */
  const avisar = () => {
    void context.ui.postMessage({ channel: CANAL_AVISOS, payload: { tipo: 'cambio' } }).catch(() => undefined)
  }

  const manejadores = crearManejadores(laboratorio)
  const conAviso = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args)
      } finally {
        avisar()
      }
    }

  const registros = await Promise.all([
    context.tools.registerTool(listarFlujos, (entrada) => manejadores.listarFlujos(entrada)),
    context.tools.registerTool(ejecutarFlujo, conAviso(manejadores.ejecutarFlujo)),
    context.tools.registerTool(consultarTrabajo, conAviso(manejadores.consultarTrabajo)),
    context.tools.registerTool(detenerTrabajo, conAviso(manejadores.detenerTrabajo))
  ])
  if (registros.length !== HERRAMIENTAS.length) throw new Error('Herramientas sin registrar')

  // Tiempo real con el CDE: mientras Kun está abierto, el Laboratorio lo ve «en línea» y sus nodos Kun le hablan.
  const puente = new Puente(
    { servidor: async () => (await ajustes.leer()).servidor, clave: () => ajustes.clave() },
    () => conexion.kunParaPuente(),
    avisar,
    undefined,
    // Un trabajo del proyecto cambió: si es de este Kun y seguía abierto, se consulta ya y el panel se repinta.
    (aviso) =>
      void (async () => {
        try {
          const propio = (await laboratorio.trabajos(false)).find((t) => t.id === aviso.id)
          if (propio && !esFinal(propio.estado)) await laboratorio.consultar(aviso.id)
        } catch {
          // el panel lo verá en su consulta de respaldo
        }
        avisar()
      })()
  )
  void puente.iniciar()
  let reinicio: ReturnType<typeof setTimeout> | undefined
  const reiniciarPuente = () => {
    if (reinicio) clearTimeout(reinicio)
    reinicio = setTimeout(() => void puente.iniciar(), 1500) // se escribe letra a letra en Ajustes
  }

  const comandos = crearComandos(laboratorio, avisar, () => puente.estado === 'conectado')
  const comandosConexion = crearComandosConexion(conexion)
  // Los datos se cambian en Ajustes de Kun: el panel se repinta al instante.
  const cambiosAjustes = context.configuration.onDidChange(() => {
    avisar()
    reiniciarPuente()
  })
  const registrosComandos = await Promise.all([
    context.commands.registerCommand(COMANDOS.estado, () => comandos.estado()),
    context.commands.registerCommand(COMANDOS.ejecutar, (args) => comandos.ejecutar(args)),
    context.commands.registerCommand(COMANDOS.consultar, (args) => comandos.consultar(args)),
    context.commands.registerCommand(COMANDOS.detener, (args) => comandos.detener(args)),
    context.commands.registerCommand(COMANDOS.abrirServidor, () => comandos.abrirServidor()),
    context.commands.registerCommand(COMANDOS.borrarTrabajos, (args) => comandos.borrarTrabajos(args)),
    context.commands.registerCommand(COMANDOS.conexion, () => comandosConexion.estado()),
    context.commands.registerCommand(COMANDOS.probarConexion, () => comandosConexion.probar()),
    context.commands.registerCommand(COMANDOS.registrarKun, () => comandosConexion.registrarKun())
  ])

  context.subscriptions.add(...registros, ...registrosComandos, cambiosAjustes, {
    dispose: () => {
      if (reinicio) clearTimeout(reinicio)
      puente.parar()
    }
  })
}

export async function deactivate(): Promise<void> {
  // Kun libera context.subscriptions y cancela las herramientas en curso.
}
