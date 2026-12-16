import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Jest 29 does not define import.meta.dirname, so the unit tests need the fallback.
export const serverDirectory = path.dirname(import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url)));
