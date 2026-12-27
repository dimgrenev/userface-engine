export const USERFACE_CONTRACT_FILE = 'userface.json';

/** Explicit native contracts win over automatic and historical names. */
export function getComponentUserfaceJsonFileNames(componentName: string): string[] {
  const name = String(componentName || '').trim();
  return [...new Set([
    ...(name ? [name + '.userface.json'] : []),
    USERFACE_CONTRACT_FILE,
    ...(name ? [name + '.json', name + '.face.json'] : []),
    'face.json', 'face.face.json',
  ])];
}
