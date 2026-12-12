import { TANDA } from '../../compartido/contrato'
import { el } from './dom'

/**
 * «Mostrar más» de una lista del panel: de 10 en 10. Recuerda cuántos se ven
 * entre repintados, así el refresco automático no vuelve a recortar la lista.
 */
export class Paginador {
  cuantos = TANDA

  constructor(
    private readonly pie: HTMLElement,
    private readonly repintar: () => void
  ) {}

  /** Vuelve a los 10 primeros (por ejemplo, al cambiar la búsqueda). */
  reiniciar(): void {
    this.cuantos = TANDA
  }

  /** Pinta los botones bajo la lista. `quedan`: los que aún no se ven. */
  pintar(quedan: number, total: number): void {
    const botones: HTMLButtonElement[] = []
    if (quedan > 0) {
      const mas = el(
        'button',
        { type: 'button', class: 'boton secundario chico' },
        `Mostrar ${Math.min(TANDA, quedan)} más (quedan ${quedan})`
      )
      mas.addEventListener('click', () => {
        this.cuantos += TANDA
        this.repintar()
      })
      botones.push(mas)
    }
    if (this.cuantos > TANDA && total > TANDA) {
      const menos = el('button', { type: 'button', class: 'boton secundario chico' }, 'Mostrar menos')
      menos.addEventListener('click', () => {
        this.reiniciar()
        this.repintar()
      })
      botones.push(menos)
    }
    this.pie.replaceChildren(...botones)
    this.pie.hidden = !botones.length
  }
}
