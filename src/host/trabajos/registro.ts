import type { ScopedStorageApi, JsonValue } from '@kun/extension-api'
import { sePuedeBorrar, type Trabajo } from '../../compartido/contrato.js'

const CLAVE = 'trabajos-recientes'
const MAXIMO = 30
const MAX_RESULTADO = 4000

/**
 * Historial de trabajos recientes en el almacén global de la extensión.
 * Sirve al panel y para saber de qué conversación vino cada trabajo.
 * Los cambios se serializan para que dos herramientas a la vez no se pisen.
 */
export class RegistroTrabajos {
  private cola: Promise<unknown> = Promise.resolve()

  constructor(private readonly almacen: ScopedStorageApi) {}

  async lista(): Promise<Trabajo[]> {
    const valor = await this.almacen.get(CLAVE)
    return Array.isArray(valor) ? (valor as unknown as Trabajo[]) : []
  }

  async buscar(id: string): Promise<Trabajo | undefined> {
    return (await this.lista()).find((t) => t.id === id)
  }

  /** Inserta o actualiza un trabajo y lo deja el primero de la lista. */
  guardar(trabajo: Trabajo): Promise<Trabajo> {
    return this.mutar(() => trabajo) as Promise<Trabajo>
  }

  /** Aplica cambios a un trabajo existente; devuelve undefined si no está. */
  actualizar(id: string, cambios: Partial<Trabajo>): Promise<Trabajo | undefined> {
    return this.mutar((lista) => {
      const actual = lista.find((t) => t.id === id)
      return actual ? { ...actual, ...cambios, actualizado: new Date().toISOString() } : undefined
    })
  }

  /**
   * Quita trabajos del historial (no toca el servidor). Los que siguen en
   * curso no se quitan: hay que detenerlos antes. Devuelve cuántos se quitaron
   * y cuántos se dejaron por estar en curso.
   */
  borrar(ids: readonly string[]): Promise<{ borrados: number; enCurso: number }> {
    const pedidos = new Set(ids)
    const paso = this.cola.then(async () => {
      const lista = await this.lista()
      const quitar = lista.filter((t) => pedidos.has(t.id) && sePuedeBorrar(t))
      const enCurso = lista.filter((t) => pedidos.has(t.id) && !sePuedeBorrar(t)).length
      if (quitar.length) {
        const fuera = new Set(quitar.map((t) => t.id))
        await this.almacen.set(CLAVE, lista.filter((t) => !fuera.has(t.id)) as unknown as JsonValue)
      }
      return { borrados: quitar.length, enCurso }
    })
    this.cola = paso.catch(() => undefined)
    return paso
  }

  private mutar(cambio: (lista: Trabajo[]) => Trabajo | undefined): Promise<Trabajo | undefined> {
    const paso = this.cola.then(async () => {
      const lista = await this.lista()
      const nuevo = cambio(lista)
      if (!nuevo) return undefined
      const limpio: Trabajo = {
        ...nuevo,
        ...(nuevo.resultado !== undefined ? { resultado: nuevo.resultado.slice(0, MAX_RESULTADO) } : {})
      }
      const resto = lista.filter((t) => t.id !== limpio.id)
      await this.almacen.set(CLAVE, [limpio, ...resto].slice(0, MAXIMO) as unknown as JsonValue)
      return limpio
    })
    this.cola = paso.catch(() => undefined)
    return paso
  }
}
