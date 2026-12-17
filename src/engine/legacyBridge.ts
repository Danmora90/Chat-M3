import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let cachedRootDir: string | null = null;

/**
 * Encuentra el directorio raíz de Chat-M3 independientemente de si se ejecuta desde src/engine o dist-engine.
 */
export function getProjectRoot(): string {
  if (cachedRootDir) return cachedRootDir;

  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(current, 'src', 'services', 'supabase.js');
    if (fs.existsSync(candidate)) {
      cachedRootDir = current;
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  cachedRootDir = process.cwd();
  return cachedRootDir;
}

/**
 * Importa dinámicamente un módulo ESM legado ubicado bajo Chat-M3/src/
 */
export async function importLegacyModule<T = Record<string, any>>(relativeFromSrc: string): Promise<T> {
  const cleanRel = relativeFromSrc.replace(/^\/+/, '');
  const fullPath = path.join(getProjectRoot(), 'src', cleanRel);
  return import(pathToFileURL(fullPath).href) as Promise<T>;
}
