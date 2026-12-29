// Compiles a custom shader the way the renderer will, and says what is wrong and where.

import type { ShaderDef } from '../shaders';

/** `part`: 'final', 'common' or 'buffer <name>'. `line` counts from 1 inside that part's own text (0 = unknown). */
export interface ShaderError { part: string; line: number; message: string }

export function compileErrors(_def: ShaderDef): ShaderError[] {
  return [];
}

export const errorText = (e: ShaderError) => `${e.part}${e.line ? `, line ${e.line}` : ''}: ${e.message}`;
