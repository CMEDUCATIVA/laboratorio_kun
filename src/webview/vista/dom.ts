/** Utilidades mínimas de DOM. Todo texto entra con textContent (nunca HTML). */

type Hijo = Node | string | null | undefined | false

export function el<K extends keyof HTMLElementTagNameMap>(
  etiqueta: K,
  atributos: Record<string, string | boolean | undefined> = {},
  ...hijos: Hijo[]
): HTMLElementTagNameMap[K] {
  const nodo = document.createElement(etiqueta)
  for (const [nombre, valor] of Object.entries(atributos)) {
    if (valor === undefined || valor === false) continue
    if (nombre === 'class') nodo.className = String(valor)
    else nodo.setAttribute(nombre, valor === true ? '' : valor)
  }
  for (const hijo of hijos) {
    if (hijo === null || hijo === undefined || hijo === false) continue
    nodo.append(typeof hijo === 'string' ? document.createTextNode(hijo) : hijo)
  }
  return nodo
}

export function requerido<T extends HTMLElement>(selector: string): T {
  const nodo = document.querySelector<T>(selector)
  if (!nodo) throw new Error(`Falta ${selector} en el panel`)
  return nodo
}

const formato = new Intl.RelativeTimeFormat('es', { numeric: 'auto' })

export function haceCuanto(iso: string, ahora = Date.now()): string {
  const segundos = Math.round((Date.parse(iso) - ahora) / 1000)
  if (!Number.isFinite(segundos)) return ''
  const abs = Math.abs(segundos)
  if (abs < 45) return 'ahora'
  if (abs < 3600) return formato.format(Math.round(segundos / 60), 'minute')
  if (abs < 86400) return formato.format(Math.round(segundos / 3600), 'hour')
  return formato.format(Math.round(segundos / 86400), 'day')
}

export function corto(id: string, largo = 8): string {
  const limpio = id.replace(/^thr_/, '')
  return limpio.length > largo ? limpio.slice(0, largo) : limpio
}
