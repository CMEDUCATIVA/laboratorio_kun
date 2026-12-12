import { ExtensionHostClient, type HostTransport, type JsonValue } from '@kun/extension-api'
import {
  CANAL_AVISOS,
  COMANDOS,
  esFinal,
  type RespuestaAccion,
  terminadosDesde,
  type ResumenPanel
} from '../compartido/contrato'
import { el, requerido } from './vista/dom'
import { VistaFlujos } from './vista/flujos'
import { VistaTrabajos } from './vista/trabajos'

declare global {
  interface Window {
    readonly kunExtension: HostTransport
  }
}

/**
 * Panel lateral del Laboratorio de Skill. No tiene red: pide todo al código
 * Node de la extensión mediante comandos y se repinta con el resumen.
 */

const cliente = new ExtensionHostClient(window.kunExtension)

const REFRESCO_ACTIVO_MS = 4000
const REFRESCO_REPOSO_MS = 30000
/** Con tiempo real el CDE avisa de cada cambio: la consulta queda solo de respaldo. */
const REFRESCO_TIEMPO_REAL_MS = 5 * 60_000

const nodos = {
  estado: requerido<HTMLElement>('#estado-servidor'),
  aviso: requerido<HTMLElement>('#aviso'),
  desconectado: requerido<HTMLElement>('#desconectado'),
  buscar: requerido<HTMLInputElement>('#buscar'),
  actualizar: requerido<HTMLButtonElement>('#actualizar'),
  abrir: requerido<HTMLButtonElement>('#abrir')
}

let ultimo: ResumenPanel | null = null
let temporizador: ReturnType<typeof setTimeout> | undefined
let cargando = false
let pendiente = false

async function ejecutarComando(id: string, args?: JsonValue): Promise<RespuestaAccion> {
  try {
    return await cliente.commands.executeCommand<JsonValue>(id, args) as unknown as RespuestaAccion
  } catch (error) {
    return { ok: false, mensaje: error instanceof Error ? error.message : String(error) }
  }
}

function avisar(texto: string, tipo: 'ok' | 'error' = 'ok'): void {
  nodos.aviso.textContent = texto
  nodos.aviso.className = `aviso ${tipo}`
  nodos.aviso.hidden = false
  window.clearTimeout(Number(nodos.aviso.dataset.t))
  nodos.aviso.dataset.t = String(window.setTimeout(() => (nodos.aviso.hidden = true), tipo === 'error' ? 8000 : 3500))
}

const vistaFlujos = new VistaFlujos(requerido('#flujos'), requerido('#contador-flujos'), requerido('#pie-flujos'), {
  async ejecutar(flujo, mensaje) {
    const r = await ejecutarComando(COMANDOS.ejecutar, { flujo: flujo.id, mensaje })
    avisar(r.mensaje, r.ok ? 'ok' : 'error')
    if (r.ok) void refrescar()
    return r.ok
  }
})

const vistaTrabajos = new VistaTrabajos(
  {
    lista: requerido('#trabajos'),
    contador: requerido('#contador-trabajos'),
    pie: requerido('#pie-trabajos'),
    barra: requerido('#barra-trabajos'),
    todos: requerido('#marcar-todos'),
    borrar: requerido('#borrar-trabajos'),
    textoBorrar: requerido('#texto-borrar')
  },
  {
    async detener(trabajo) {
      const r = await ejecutarComando(COMANDOS.detener, { trabajo: trabajo.id })
      avisar(r.mensaje, r.ok ? 'ok' : 'error')
      void refrescar()
    },
    async borrar(ids) {
      const r = await ejecutarComando(COMANDOS.borrarTrabajos, { trabajos: ids })
      avisar(r.mensaje, r.ok ? 'ok' : 'error')
      await refrescar()
      return r.ok
    }
  }
)

function pintarServidor(resumen: ResumenPanel): void {
  const { servidor } = resumen
  nodos.estado.className = `estado ${servidor.conectado ? 'conectado' : 'caido'}`
  const texto = nodos.estado.querySelector('.texto')
  if (texto) {
    texto.textContent = servidor.conectado
      ? `Conectado${servidor.version ? ` · v${servidor.version}` : ''}${servidor.tiempoReal ? ' · tiempo real' : ''}`
      : 'Sin conexión'
  }
  nodos.estado.title = servidor.direccion
  nodos.desconectado.hidden = servidor.conectado
  if (!servidor.conectado) {
    nodos.desconectado.replaceChildren(
      el('strong', {}, 'No se pudo conectar con el CDE'),
      el('p', {}, servidor.motivo),
      el('p', { class: 'ayuda' }, 'URL: ', el('span', { class: 'mono' }, servidor.direccion || '(sin configurar)')),
      el('p', { class: 'ayuda' }, 'Revisa la URL de la API del CDE y el token del CDE en Ajustes (menú File → Settings) → Extensions → Laboratorio de Skill. Los dos están en la página «API» del Laboratorio de tu proyecto.')
    )
  }
}

/** Aviso cuando un trabajo en marcha termina con el panel abierto. */
function avisarTerminados(antes: ResumenPanel | null, ahora: ResumenPanel): void {
  if (!antes) return
  const terminados = terminadosDesde(antes.trabajos, ahora.trabajos)
  if (!terminados.length) return
  const fallo = terminados.find((t) => t.estado !== 'terminado')
  const nombres = terminados.map((t) => `«${t.flujoNombre}»`).join(', ')
  if (fallo) avisar(`${nombres}: no terminó bien. Mira «Trabajos recientes».`, 'error')
  else avisar(`${nombres} ${terminados.length === 1 ? 'terminó' : 'terminaron'}. El resultado está en «Trabajos recientes».`)
}

function pintar(resumen: ResumenPanel): void {
  avisarTerminados(ultimo, resumen)
  ultimo = resumen
  pintarServidor(resumen)
  vistaFlujos.pintar(resumen.flujos, nodos.buscar.value, resumen.soloPublicados, resumen.servidor.conectado)
  vistaTrabajos.pintar(resumen.trabajos)
}

function programar(resumen: ResumenPanel | null): void {
  clearTimeout(temporizador)
  const activos = resumen?.trabajos.some((t) => !esFinal(t.estado) && t.estado !== 'desconocido')
  const tiempoReal = resumen?.servidor.conectado === true && resumen.servidor.tiempoReal === true
  temporizador = setTimeout(
    () => void refrescar(),
    tiempoReal ? REFRESCO_TIEMPO_REAL_MS : activos ? REFRESCO_ACTIVO_MS : REFRESCO_REPOSO_MS
  )
}

async function refrescar(): Promise<void> {
  if (cargando) {
    pendiente = true
    return
  }
  cargando = true
  nodos.actualizar.classList.add('girando')
  try {
    const resumen = await cliente.commands.executeCommand<JsonValue>(COMANDOS.estado) as unknown as ResumenPanel
    pintar(resumen)
    void cliente.ui.setViewState(resumen as unknown as JsonValue).catch(() => undefined)
  } catch (error) {
    avisar(error instanceof Error ? error.message : String(error), 'error')
  } finally {
    cargando = false
    nodos.actualizar.classList.remove('girando')
    programar(ultimo)
    if (pendiente) {
      pendiente = false
      void refrescar()
    }
  }
}

async function aplicarTema(): Promise<void> {
  try {
    const tema = await cliente.ui.getTheme()
    document.documentElement.dataset.tema = tema.kind
  } catch {
    // sin tema: se usa prefers-color-scheme
  }
}

nodos.actualizar.addEventListener('click', () => void refrescar())
nodos.abrir.addEventListener('click', async () => {
  const r = await ejecutarComando(COMANDOS.abrirServidor)
  avisar(r.mensaje, r.ok ? 'ok' : 'error')
})
nodos.buscar.addEventListener('input', () => {
  if (ultimo) vistaFlujos.pintar(ultimo.flujos, nodos.buscar.value, ultimo.soloPublicados, ultimo.servidor.conectado)
})

// Avisos del host: un trabajo cambió o se tocaron los Ajustes de la extensión.
cliente.ui.onDidReceiveMessage((mensaje) => {
  if (mensaje.channel !== CANAL_AVISOS) return
  void refrescar()
})
cliente.ui.onDidChangeTheme((tema) => {
  document.documentElement.dataset.tema = tema.kind
})
window.addEventListener('pagehide', () => {
  clearTimeout(temporizador)
  void cliente.dispose()
}, { once: true })

void aplicarTema()
const guardado = await cliente.ui.getViewState<JsonValue>().catch(() => undefined)
if (guardado && typeof guardado === 'object' && !Array.isArray(guardado) && 'servidor' in guardado) {
  pintar(guardado as unknown as ResumenPanel)
}
void refrescar()
