import type { ExtensionToolDeclarationInput } from '@kun/extension-api'

/**
 * Declaraciones de las herramientas. Deben coincidir con
 * contributes.tools de kun-extension.json (lo comprueba la prueba
 * `manifiesto.test`).
 */

export const listarFlujos = {
  id: 'listar-flujos',
  description:
    'Lista los flujos disponibles en el Laboratorio de Skill (id, nombre, descripción y proyecto). Úsala antes de ejecutar un flujo si no conoces su id exacto.',
  inputSchema: {
    type: 'object',
    properties: {
      buscar: { type: 'string', description: 'Texto opcional para filtrar por nombre o descripción.' }
    },
    additionalProperties: false
  },
  sideEffects: 'read',
  idempotent: true,
  maxOutputBytes: 65536
} satisfies ExtensionToolDeclarationInput

export const ejecutarFlujo = {
  id: 'ejecutar-flujo',
  description:
    'Ejecuta un flujo del Laboratorio de Skill con un mensaje de entrada. Espera unos segundos: si termina, devuelve el resultado; si sigue trabajando, devuelve el id del trabajo: entonces termina tu turno sin vigilarlo. Lo que el flujo necesite de ti y su resultado llegarán a esta misma conversación.',
  inputSchema: {
    type: 'object',
    properties: {
      flujo: { type: 'string', description: 'Id o nombre exacto del flujo (ver listar-flujos).' },
      mensaje: { type: 'string', description: 'Texto de entrada que recibirá el flujo.' }
    },
    required: ['flujo', 'mensaje'],
    additionalProperties: false
  },
  sideEffects: 'external',
  idempotent: false,
  maxOutputBytes: 262144
} satisfies ExtensionToolDeclarationInput

export const consultarTrabajo = {
  id: 'consultar-trabajo',
  description: 'Consulta el estado y, si terminó, el resultado de un trabajo lanzado con ejecutar-flujo. Úsala cuando el usuario lo pida; no la repitas en bucle para vigilar un flujo en marcha.',
  inputSchema: {
    type: 'object',
    properties: {
      trabajo: { type: 'string', description: 'Id del trabajo devuelto por ejecutar-flujo.' }
    },
    required: ['trabajo'],
    additionalProperties: false
  },
  sideEffects: 'read',
  idempotent: true,
  maxOutputBytes: 262144
} satisfies ExtensionToolDeclarationInput

export const detenerTrabajo = {
  id: 'detener-trabajo',
  description: 'Detiene un trabajo del Laboratorio de Skill que sigue en marcha. Úsala solo si el usuario te pide parar el flujo. Si es el propio flujo quien te escribe que pares o que no puede seguir, no la uses: contéstale y el flujo terminará solo.',
  inputSchema: {
    type: 'object',
    properties: {
      trabajo: { type: 'string', description: 'Id del trabajo a detener.' }
    },
    required: ['trabajo'],
    additionalProperties: false
  },
  sideEffects: 'external',
  idempotent: true,
  maxOutputBytes: 16384
} satisfies ExtensionToolDeclarationInput

export const HERRAMIENTAS = [listarFlujos, ejecutarFlujo, consultarTrabajo, detenerTrabajo] as const
