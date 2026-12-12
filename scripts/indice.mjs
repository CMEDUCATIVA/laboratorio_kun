#!/usr/bin/env node
/**
 * Escribe index.json (Kun Custom HTTPS Index v1) con la versión empaquetada en
 * dist-paquete/. Conserva las versiones anteriores del índice: una versión
 * publicada no se cambia (Kun comprueba su sha256).
 * Uso: node scripts/indice.mjs   (después de `npm run pack`)
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = 'https://github.com/CMEDUCATIVA/laboratorio_kun'
const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const m = JSON.parse(readFileSync(join(raiz, 'kun-extension.json'), 'utf8'))
const id = `${m.publisher}.${m.name}`
const fichero = `${id}-${m.version}.kunx`
const paquete = join(raiz, 'dist-paquete', fichero)
if (!existsSync(paquete)) throw new Error(`Falta ${paquete}: ¿npm run pack?`)

const version = {
  version: m.version,
  url: `${REPO}/releases/download/v${m.version}/${fichero}`,
  sha256: createHash('sha256').update(readFileSync(paquete)).digest('hex'),
  engines: m.engines,
  apiVersion: m.apiVersion,
  permissions: m.permissions
}

const ruta = join(raiz, 'index.json')
const indice = existsSync(ruta) ? JSON.parse(readFileSync(ruta, 'utf8')) : { schemaVersion: 1, extensions: [] }
let entrada = indice.extensions.find((e) => e.id === id)
if (!entrada) indice.extensions.push((entrada = { id, versions: [] }))
Object.assign(entrada, { id, name: m.displayName ?? m.name, description: m.description, publisher: m.publisher })
const previa = entrada.versions.find((v) => v.version === m.version)
if (previa && previa.sha256 !== version.sha256) {
  throw new Error(`La versión ${m.version} ya está en el índice con otro sha256: sube la versión en kun-extension.json.`)
}
entrada.versions = [version, ...entrada.versions.filter((v) => v.version !== m.version)]
// Orden fijo de campos (id, name, description, publisher, versions)
indice.extensions = indice.extensions.map(({ id, name, description, publisher, versions }) => ({ id, name, description, publisher, versions }))
writeFileSync(ruta, `${JSON.stringify(indice, null, 2)}\n`)
console.log(`index.json: ${id} ${m.version} sha256 ${version.sha256}`)
