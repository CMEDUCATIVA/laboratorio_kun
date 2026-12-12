import type { Flujo } from '../../compartido/contrato.js'
import { ErrorServidor, type ClienteServidor } from '../servidor/cliente.js'

/** Forma (parcial) de un flujo tal como lo lista el servidor. */
type FlujoServidor = {
  id?: unknown
  name?: unknown
  description?: unknown
  folder_id?: unknown
  mcp_enabled?: unknown
  is_component?: unknown
}

type ProyectoServidor = { id?: unknown; name?: unknown }

const texto = (valor: unknown): string => (typeof valor === 'string' ? valor : '')

export function aFlujo(bruto: FlujoServidor, proyectos: ReadonlyMap<string, string>): Flujo | undefined {
  const id = texto(bruto.id)
  if (!id || bruto.is_component === true) return undefined
  return {
    id,
    nombre: texto(bruto.name) || id,
    descripcion: texto(bruto.description),
    proyecto: proyectos.get(texto(bruto.folder_id)) ?? '',
    publicado: bruto.mcp_enabled === true
  }
}

/** Catálogo de flujos del servidor. */
export class Catalogo {
  constructor(private readonly cliente: ClienteServidor) {}

  async listar(soloPublicados: boolean): Promise<Flujo[]> {
    const [brutos, proyectos] = await Promise.all([
      this.cliente.get<unknown>('/flujos'),
      this.proyectos()
    ])
    const lista = Array.isArray(brutos)
      ? brutos
      : Array.isArray((brutos as { items?: unknown } | null)?.items)
        ? (brutos as { items: unknown[] }).items
        : []
    return lista
      .map((f) => aFlujo(f as FlujoServidor, proyectos))
      .filter((f): f is Flujo => f !== undefined && (!soloPublicados || f.publicado))
      .sort((a, b) => a.proyecto.localeCompare(b.proyecto) || a.nombre.localeCompare(b.nombre))
  }

  /**
   * Resuelve un flujo por id o por nombre (sin distinguir mayúsculas).
   * Un nombre repetido es un error explícito: nunca se elige uno al azar.
   */
  async resolver(referencia: string, soloPublicados: boolean): Promise<Flujo> {
    const buscado = referencia.trim()
    if (!buscado) throw new ErrorServidor('Falta el flujo: indica su id o su nombre.', 'FLUJO_VACIO')
    const flujos = await this.listar(soloPublicados)
    const porId = flujos.find((f) => f.id === buscado)
    if (porId) return porId
    const normal = buscado.toLocaleLowerCase()
    const porNombre = flujos.filter((f) => f.nombre.toLocaleLowerCase() === normal)
    if (porNombre.length === 1) return porNombre[0]!
    if (porNombre.length > 1) {
      throw new ErrorServidor(
        `Hay ${porNombre.length} flujos llamados «${buscado}». Usa el id: ${porNombre.map((f) => f.id).join(', ')}.`,
        'FLUJO_AMBIGUO'
      )
    }
    const aviso = soloPublicados ? ' (solo se muestran los flujos publicados como herramienta)' : ''
    throw new ErrorServidor(`No encontré el flujo «${buscado}»${aviso}. Usa listar-flujos para ver los disponibles.`, 'FLUJO_NO_ENCONTRADO')
  }

  /** Nodos Kun Hook del flujo; vacío si no tiene (o no se pudo leer). */
  async kunHooks(flujoId: string): Promise<string[]> {
    try {
      return nodosKunHook(await this.cliente.get<unknown>(`/flujos/${encodeURIComponent(flujoId)}`, 20))
    } catch {
      return []
    }
  }

  private async proyectos(): Promise<Map<string, string>> {
    try {
      const lista = await this.cliente.get<ProyectoServidor[]>('/proyectos')
      return new Map(
        (Array.isArray(lista) ? lista : [])
          .map((p) => [texto(p.id), texto(p.name)] as const)
          .filter(([id]) => id)
      )
    } catch {
      return new Map() // los nombres de proyecto son decorativos
    }
  }
}

/** Tipo de nodo del Kun Hook (su `name` en el servidor). */
export const TIPO_KUN_HOOK = 'KunHook'

/** Ids de los nodos Kun Hook de un flujo (inicio del flujo cuando lo lanza Kun). */
export function nodosKunHook(flujo: unknown): string[] {
  const nodos = (flujo as { data?: { nodes?: unknown } } | null)?.data?.nodes
  if (!Array.isArray(nodos)) return []
  return nodos
    .map((n) => n as { id?: unknown; data?: { type?: unknown } })
    .filter((n) => {
      const tipo = typeof n.data?.type === 'string' ? n.data.type : ''
      return typeof n.id === 'string' && (tipo === TIPO_KUN_HOOK || /:KunHook@/.test(tipo) || /:KunHook@/.test(n.id))
    })
    .map((n) => n.id as string)
}

export function filtrar(flujos: Flujo[], buscar: string): Flujo[] {
  const t = buscar.trim().toLocaleLowerCase()
  if (!t) return flujos
  return flujos.filter((f) => `${f.nombre}\n${f.descripcion}\n${f.proyecto}`.toLocaleLowerCase().includes(t))
}
