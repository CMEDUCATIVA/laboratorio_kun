import {
  esFinal,
  motivoVisible,
  recortar,
  sePuedeBorrar,
  type EstadoTrabajo,
  type Trabajo
} from '../../compartido/contrato'
import { corto, el, haceCuanto } from './dom'
import { Paginador } from './paginador'

export type AccionesTrabajos = {
  detener: (trabajo: Trabajo) => Promise<void>
  /** Quita trabajos del historial; devuelve si se borró alguno. */
  borrar: (ids: string[]) => Promise<boolean>
}

export type NodosTrabajos = {
  lista: HTMLUListElement
  contador: HTMLElement
  pie: HTMLElement
  /** Barra sobre la lista con «marcar todos» y la papelera. */
  barra: HTMLElement
  /** Casilla «marcar todos». */
  todos: HTMLInputElement
  /** Botón papelera. */
  borrar: HTMLButtonElement
  /** Texto junto a la papelera (cuántos, o la pregunta de confirmación). */
  textoBorrar: HTMLElement
}

const ETIQUETA: Record<EstadoTrabajo, string> = {
  'en-cola': 'En cola',
  'en-marcha': 'En marcha',
  'esperando-persona': 'Espera decisión',
  terminado: 'Terminado',
  fallido: 'Fallido',
  detenido: 'Detenido',
  agotado: 'Agotado',
  desconocido: 'Desconocido'
}

const enCurso = (t: Trabajo) => !esFinal(t.estado) && t.estado !== 'desconocido'

/** Tiempo que la papelera espera la confirmación. */
const CONFIRMAR_MS = 4000

/**
 * Historial de trabajos con su estado, el motivo si falló y, al desplegar, el
 * resultado. Muestra 10 y «Mostrar más» de 10 en 10; los que están en curso se
 * ven siempre.
 *
 * Cada tarjeta lleva una casilla. Encima de la lista, «marcar todos» (en la
 * columna de las casillas) y la papelera (al borde derecho), que
 * pide un segundo clic para confirmar. Solo se quitan del historial de este
 * panel (el servidor no se toca); los que siguen en curso no se pueden marcar.
 */
export class VistaTrabajos {
  private desplegados = new Set<string>()
  private seleccion = new Set<string>()
  private armado: ReturnType<typeof setTimeout> | undefined
  private borrando = false
  private trabajos: Trabajo[] = []
  private readonly paginas: Paginador

  constructor(
    private readonly n: NodosTrabajos,
    private readonly acciones: AccionesTrabajos
  ) {
    this.paginas = new Paginador(n.pie, () => this.pintar(this.trabajos))
    n.todos.addEventListener('change', () => {
      const borrables = this.trabajos.filter(sePuedeBorrar)
      if (n.todos.checked) for (const t of borrables) this.seleccion.add(t.id)
      else this.seleccion.clear()
      this.desarmar()
      this.pintar(this.trabajos)
    })
    n.borrar.addEventListener('click', () => void this.pulsarBorrar())
  }

  pintar(trabajos: Trabajo[]): void {
    this.trabajos = trabajos
    // Fuera de la selección lo que ya no está o volvió a estar en curso.
    const borrables = new Set(trabajos.filter(sePuedeBorrar).map((t) => t.id))
    for (const id of this.seleccion) if (!borrables.has(id)) this.seleccion.delete(id)

    const { visibles, quedan } = recortar(trabajos, this.paginas.cuantos, enCurso)
    const abiertos = trabajos.filter(enCurso).length
    this.n.contador.textContent = abiertos
      ? `${abiertos} en curso`
      : visibles.length < trabajos.length
        ? `${visibles.length} de ${trabajos.length}`
        : trabajos.length
          ? String(trabajos.length)
          : ''
    this.paginas.pintar(quedan, trabajos.length)
    this.pintarControles()

    if (!trabajos.length) {
      this.n.lista.replaceChildren(
        el('li', { class: 'vacio' }, 'Aún no hay trabajos. Lanza un flujo desde aquí o pídeselo al agente en una conversación.')
      )
      return
    }
    this.n.lista.replaceChildren(...visibles.map((t) => this.fila(t)))
  }

  private desarmar(): void {
    clearTimeout(this.armado)
    this.armado = undefined
  }

  /** «Marcar todos» y papelera de la barra. */
  private pintarControles(): void {
    const borrables = this.trabajos.filter(sePuedeBorrar).length
    const cuantos = this.seleccion.size
    const hayTrabajos = this.trabajos.length > 0

    this.n.barra.hidden = !hayTrabajos
    this.n.todos.disabled = !borrables
    this.n.todos.checked = borrables > 0 && cuantos === borrables
    this.n.todos.indeterminate = cuantos > 0 && cuantos < borrables
    this.n.todos.title = this.n.todos.checked
      ? 'Desmarcar todos'
      : `Marcar todos los finalizados (${borrables})`
    this.n.todos.setAttribute('aria-label', this.n.todos.title)

    this.n.borrar.disabled = !cuantos || this.borrando
    this.n.borrar.classList.toggle('armado', Boolean(this.armado))
    const titulo = this.borrando
      ? 'Borrando…'
      : this.armado
        ? `Pulsa otra vez para quitar ${cuantos} del historial`
        : cuantos
          ? `Quitar ${cuantos} del historial (el servidor no se toca)`
          : 'Marca trabajos para quitarlos del historial'
    this.n.borrar.title = titulo
    this.n.borrar.setAttribute('aria-label', titulo)
    this.n.textoBorrar.textContent = this.borrando
      ? 'Borrando…'
      : this.armado
        ? `¿Borrar ${cuantos}?`
        : cuantos
          ? String(cuantos)
          : ''
  }

  private async pulsarBorrar(): Promise<void> {
    if (!this.seleccion.size || this.borrando) return
    if (!this.armado) {
      this.armado = setTimeout(() => {
        this.armado = undefined
        this.pintarControles()
      }, CONFIRMAR_MS)
      this.pintarControles()
      return
    }
    this.desarmar()
    this.borrando = true
    this.pintarControles()
    try {
      if (await this.acciones.borrar([...this.seleccion])) this.seleccion.clear()
    } finally {
      this.borrando = false
      this.pintar(this.trabajos)
    }
  }

  private casilla(trabajo: Trabajo, item: HTMLLIElement): HTMLInputElement {
    const borrable = sePuedeBorrar(trabajo)
    const casilla = el('input', {
      type: 'checkbox',
      class: 'casilla',
      'aria-label': `Marcar «${trabajo.flujoNombre}»`,
      title: borrable ? 'Marcar' : 'En curso: detenlo antes de borrarlo',
      disabled: !borrable
    })
    casilla.checked = this.seleccion.has(trabajo.id)
    casilla.addEventListener('change', () => {
      if (casilla.checked) this.seleccion.add(trabajo.id)
      else this.seleccion.delete(trabajo.id)
      item.classList.toggle('marcada', casilla.checked)
      this.desarmar()
      this.pintarControles()
    })
    return casilla
  }

  private fila(trabajo: Trabajo): HTMLLIElement {
    const desplegado = this.desplegados.has(trabajo.id)
    const activo = enCurso(trabajo)
    const origen =
      trabajo.origen === 'agente'
        ? trabajo.conversacion
          ? `Agente · conversación ${corto(trabajo.conversacion)}`
          : 'Agente'
        : 'Panel'

    const cabeza = el(
      'button',
      { type: 'button', class: 'cabeza-trabajo', 'aria-expanded': String(desplegado) },
      el('span', { class: `insignia ${trabajo.estado}` }, ETIQUETA[trabajo.estado]),
      el('span', { class: 'nombre' }, trabajo.flujoNombre),
      el('span', { class: 'tiempo', title: new Date(trabajo.creado).toLocaleString('es') }, haceCuanto(trabajo.creado))
    )
    cabeza.addEventListener('click', () => {
      if (desplegado) this.desplegados.delete(trabajo.id)
      else this.desplegados.add(trabajo.id)
      cabeza.closest('li')?.replaceWith(this.fila(trabajo))
    })

    const marcada = this.seleccion.has(trabajo.id)
    const item = el('li', { class: `tarjeta trabajo${activo ? ' en-curso' : ''}${marcada ? ' marcada' : ''}` })
    item.append(el('div', { class: 'fila-seleccion' }, this.casilla(trabajo, item), cabeza))
    item.append(el('p', { class: 'meta' }, origen, ' · ', el('span', { class: 'mono', title: trabajo.id }, corto(trabajo.id))))
    const motivo = motivoVisible(trabajo)
    if (motivo && !desplegado) item.append(el('p', { class: 'motivo-fallo', title: motivo }, motivo))
    if (desplegado) {
      item.append(el('p', { class: 'entrada' }, el('strong', {}, 'Entrada: '), trabajo.entrada || '—'))
      if (trabajo.resultado) item.append(el('pre', { class: 'resultado' }, trabajo.resultado))
      else if (activo) item.append(el('p', { class: 'ayuda' }, 'Sin resultado todavía.'))
    }
    if (activo) {
      const detener = el('button', { type: 'button', class: 'boton secundario chico' }, 'Detener')
      detener.addEventListener('click', async () => {
        detener.disabled = true
        await this.acciones.detener(trabajo)
      })
      item.append(el('div', { class: 'fila derecha' }, detener))
    }
    return item
  }
}
