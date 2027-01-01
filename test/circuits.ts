// The circuit files a test walks: every listed circuit in public/ready plus the old demo circuits kept in test/circuits.
import fs from 'node:fs';
import path from 'node:path';

export const READY_DIR = 'public/ready';
export const CIRCUITS_DIR = 'test/circuits';

/** File names (like "555-blink-3d.json") of every circuit both places hold, sorted. */
export function allCircuitFiles(): string[] {
  const listed = fs.readdirSync(CIRCUITS_DIR).filter(name => name.endsWith('.json'));
  const ready = fs.readdirSync(READY_DIR).filter(name => name.endsWith('.json') && name !== 'index.json');
  return [...new Set([...ready, ...listed])].sort();
}

/** Path of a circuit by name ("555-blink-3d"). */
export function circuitPath(name: string): string {
  const readyFile = path.join(READY_DIR, `${name}.json`);
  return fs.existsSync(readyFile) ? readyFile : path.join(CIRCUITS_DIR, `${name}.json`);
}

/** File names of the default specs in test/specs. */
export function specFiles(): string[] {
  return fs.readdirSync('test/specs').filter(name => name.endsWith('.json')).sort();
}
