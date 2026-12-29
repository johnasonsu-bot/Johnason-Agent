import { pathToFileURL } from 'node:url'

/** Node ESM on Windows rejects absolute paths such as C:\pkg\index.js. */
export function importResolved(requireFn, specifier) {
  return import(pathToFileURL(requireFn.resolve(specifier)).href)
}
