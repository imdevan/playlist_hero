const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
]);

function keyName(code: string): string {
  if (code.startsWith('Key')) return code.slice(3); // KeyA -> A
  if (code.startsWith('Digit')) return code.slice(5); // Digit1 -> 1
  if (code.startsWith('Numpad')) return 'Num' + code.slice(6);
  return code; // F1, Comma, BracketLeft, ...
}

/**
 * Converts a keyboard event into a normalized combo string such as
 * "Ctrl+Alt+Shift+S". Uses `event.code`, so it is keyboard-layout
 * independent and Shift does not change the key name.
 * Returns null for lone modifier presses.
 */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(keyName(e.code));
  return parts.join('+');
}

export function hasModifier(combo: string): boolean {
  return combo.includes('+');
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'range', 'color'].includes(type);
  }
  return false;
}
