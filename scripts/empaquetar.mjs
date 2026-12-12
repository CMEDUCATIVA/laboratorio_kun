#!/usr/bin/env node
/**
 * Empaqueta la extensión en un .kunx con el mismo formato que
 * `kun extension pack` (Kun, kun/src/extensions/archive-core.ts):
 *
 *  - ZIP con yazl, cada entrada comprimida, fecha 1980-01-01 y modo 0o100644;
 *  - entradas ordenadas con localeCompare('en');
 *  - al final, kun-extension.integrity.json = {"algorithm":"sha256","files":{ruta: sha256}}
 *    (JSON con 2 espacios y salto de línea final), sin incluirse a sí mismo.
 *
 * Existe porque el CLI de Kun pide Node >= 22.19 y dependencias nativas.
 * Uso: node scripts/empaquetar.mjs   (después de `npm run build`)
 * Deja en dist-paquete/ el paquete con versión y una copia `laboratorio-skill.kunx`.
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, copyFileSync, lstatSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifiesto = JSON.parse(readFileSync(join(raiz, 'kun-extension.json'), 'utf8'))
const INTEGRIDAD = 'kun-extension.integrity.json'

// Ficheros sueltos obligatorios + los que nombra el manifiesto; carpetas enteras.
const sueltos = new Set(['kun-extension.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'vendor/kun-extension-api/LICENSE'])
for (const ruta of [manifiesto.main, manifiesto.browser, manifiesto.icon]) if (ruta) sueltos.add(ruta)
for (const vista of manifiesto.contributes?.['views.rightSidebar'] ?? []) if (vista.entry) sueltos.add(vista.entry)
const carpetas = new Set(['dist/host', 'dist/compartido'])
for (const vista of manifiesto.contributes?.['views.rightSidebar'] ?? []) for (const r of vista.localResourceRoots ?? []) carpetas.add(r)

const ficheros = new Map()
const anadir = (ruta) => {
  const absoluta = join(raiz, ruta)
  const info = lstatSync(absoluta)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`No es un fichero normal: ${ruta}`)
  ficheros.set(ruta, absoluta)
}
const recorrer = (carpeta) => {
  const absoluta = join(raiz, carpeta)
  if (!existsSync(absoluta) || !statSync(absoluta).isDirectory()) throw new Error(`Falta la carpeta ${carpeta}: ¿npm run build?`)
  for (const nombre of readdirSync(absoluta)) {
    const ruta = `${carpeta}/${nombre}`
    if (lstatSync(join(raiz, ruta)).isDirectory()) recorrer(ruta)
    else anadir(ruta)
  }
}
for (const ruta of sueltos) {
  if (!existsSync(join(raiz, ruta))) throw new Error(`Falta ${ruta}`)
  anadir(ruta)
}
for (const carpeta of carpetas) recorrer(carpeta)

const rutas = [...ficheros.keys()].sort((a, b) => a.localeCompare(b, 'en'))
const sha256 = (absoluta) => createHash('sha256').update(readFileSync(absoluta)).digest('hex')
const integridad = { algorithm: 'sha256', files: Object.fromEntries(rutas.map((r) => [r, sha256(ficheros.get(r))])) }
const contenidoIntegridad = Buffer.from(`${JSON.stringify(integridad, null, 2)}\n`, 'utf8')

const salida = join(raiz, 'dist-paquete')
mkdirSync(salida, { recursive: true })
const nombre = `${manifiesto.publisher}.${manifiesto.name}-${manifiesto.version}.kunx`
const destino = join(salida, nombre)

const zip = new yazl.ZipFile()
const fecha = new Date('1980-01-01T00:00:00.000Z')
for (const ruta of rutas) zip.addFile(ficheros.get(ruta), ruta, { mtime: fecha, mode: 0o100644, compress: true })
zip.addBuffer(contenidoIntegridad, INTEGRIDAD, { mtime: fecha, mode: 0o100644, compress: true })
zip.end()
await pipeline(zip.outputStream, createWriteStream(destino))

const fijo = join(salida, `${manifiesto.name}.kunx`)
copyFileSync(destino, fijo)
const huella = sha256(destino)
console.log(`${relative(raiz, destino).split(sep).join('/')}  ${rutas.length + 1} ficheros  sha256 ${huella}`)
console.log(`${relative(raiz, fijo).split(sep).join('/')}  (copia con nombre fijo)`)
