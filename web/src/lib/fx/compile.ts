// What is wrong with a custom shader, and where: the renderer's own compiler, in words.

import { ShaderError, compileShader } from '../shader-compile';
import type { ShaderDef } from '../shaders';

export type { ShaderError };

/** `part`: 'main', 'common', 'setup' or a buffer's name. `line` counts from 1 inside that part's own text (0 = unknown). */
export const compileErrors = (def: ShaderDef): ShaderError[] => compileShader(def).errors;

export const errorText = (e: ShaderError) => `${e.part}${e.line ? `, line ${e.line}` : ''}: ${e.message}`;
