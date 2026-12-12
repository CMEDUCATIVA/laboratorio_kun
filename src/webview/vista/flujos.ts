import { recortar, type Flujo } from '../../compartido/contrato'
import { el } from './dom'
import { Paginador } from './paginador'

export type AccionesFlujos = {
  ejecutar: (flujo: Flujo, mensaje: string) => Promise<boolean>
}

/**
 * Lista de flujos. Cada tarjeta se despliega para escribir la entrada y
 * ejecutarla. Recuerda qué tarjeta estaba abierta y su texto entre
 * repintados, para que el refresco automático no borre lo que se escribe.
 * Muestra 10 y «Mostrar más» de 10 en 10; la búsqueda mira en todos.
 */
export class VistaFlujos {
  private abierto: string | null = null
  private borradores = new Map<string, string>()
  private readonly paginas: Paginador
  private filtroAnterior = ''
  private ultimo: Parameters<VistaFlujos['pintar']> | null = null

  constructor(
    private readonly lista: HTMLUListElement,
    private readonly contador: HTMLElement,
    pie: HTMLElement,
    private readonly acciones: AccionesFlujos
  ) {
    this.paginas = new Paginador(pie, () => {
      if (this.ultimo) this.pintar(...this.ultimo)
    })
  }

  pintar(flujos: Flujo[], filtro: string, soloPublicados: boolean, conectado: boolean): void {
    this.ultimo = [flujos, filtro, soloPublicados, conectado]
    // No repintar mientras se escribe en una tarjeta abierta.
    if (this.lista.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA') return

    const t = filtro.trim().toLocaleLowerCase()
    if (t !== this.filtroAnterior) {
      this.filtroAnterior = t
      this.paginas.reiniciar()
    }
    const coinciden = t
      ? flujos.filter((f) => `${f.nombre} ${f.descripcion} ${f.proyecto}`.toLocaleLowerCase().includes(t))
      : flujos
    // La tarjeta abierta se sigue viendo aunque quede más abajo.
    const { visibles, quedan } = recortar(coinciden, this.paginas.cuantos, (f) => f.id === this.abierto)
    this.contador.textContent = !conectado
      ? ''
      : visibles.length < flujos.length
        ? `${visibles.length} de ${flujos.length}`
        : String(flujos.length)
    this.paginas.pintar(conectado ? quedan : 0, conectado ? coinciden.length : 0)

    if (!conectado) {
      this.lista.replaceChildren(el('li', { class: 'vacio' }, 'Sin conexión con el CDE.'))
      return
    }
    if (!visibles.length) {
      const texto = flujos.length
        ? 'Ningún flujo coincide con la búsqueda.'
        : soloPublicados
          ? 'No hay flujos publicados como herramienta. Publícalos como herramienta en el Laboratorio o desactiva «Solo flujos publicados» en Ajustes.'
          : 'No hay flujos en este proyecto del Laboratorio.'
      this.lista.replaceChildren(el('li', { class: 'vacio' }, texto))
      return
    }
    this.lista.replaceChildren(...visibles.map((f) => this.tarjeta(f)))
  }

  private tarjeta(flujo: Flujo): HTMLLIElement {
    const abierto = this.abierto === flujo.id
    const item = el('li', { class: `tarjeta flujo${abierto ? ' abierta' : ''}` })
    const cabeza = el(
      'button',
      { type: 'button', class: 'cabeza-flujo', 'aria-expanded': String(abierto) },
      el('span', { class: 'nombre' }, flujo.nombre),
      flujo.proyecto ? el('span', { class: 'etiqueta' }, flujo.proyecto) : null,
      !flujo.publicado ? el('span', { class: 'etiqueta tenue', title: 'No publicado como herramienta' }, 'privado') : null
    )
    cabeza.addEventListener('click', () => {
      this.abierto = abierto ? null : flujo.id
      const padre = item.parentElement
      item.replaceWith(this.tarjeta(flujo))
      if (!abierto) padre?.querySelector<HTMLTextAreaElement>(`textarea[data-flujo="${CSS.escape(flujo.id)}"]`)?.focus()
    })
    item.append(cabeza)
    if (flujo.descripcion) item.append(el('p', { class: 'descripcion' }, flujo.descripcion))
    if (abierto) item.append(this.formulario(flujo))
    return item
  }

  private formulario(flujo: Flujo): HTMLFormElement {
    const entrada = el('textarea', {
      class: 'campo',
      rows: '3',
      placeholder: 'Mensaje de entrada para el flujo…',
      'data-flujo': flujo.id
    })
    entrada.value = this.borradores.get(flujo.id) ?? ''
    entrada.addEventListener('input', () => this.borradores.set(flujo.id, entrada.value))
    const boton = el('button', { type: 'submit', class: 'boton' }, 'Ejecutar')
    const formulario = el('form', { class: 'form-flujo' }, entrada, el('div', { class: 'fila derecha' }, boton))
    entrada.addEventListener('keydown', (evento) => {
      if (evento.key === 'Enter' && (evento.ctrlKey || evento.metaKey)) formulario.requestSubmit()
    })
    formulario.addEventListener('submit', async (evento) => {
      evento.preventDefault()
      if (!entrada.value.trim()) {
        entrada.focus()
        return
      }
      boton.disabled = true
      boton.textContent = 'Lanzando…'
      const ok = await this.acciones.ejecutar(flujo, entrada.value)
      boton.disabled = false
      boton.textContent = 'Ejecutar'
      if (ok) {
        this.borradores.delete(flujo.id)
        entrada.value = ''
      }
    })
    return formulario
  }
}
