let el: HTMLDivElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Shows a toast. `ms` = 0 keeps it up until the next toast replaces it. */
export function toast(message: string, kind: 'info' | 'success' | 'error' | 'loading' = 'info', ms = 2500) {
  if (!el || !el.isConnected) {
    el = document.createElement('div');
    el.className = 'ph-toast';
    el.setAttribute('role', 'status');
    document.documentElement.appendChild(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('ph-toast--visible');
  clearTimeout(timer);
  if (ms > 0) timer = setTimeout(() => el?.classList.remove('ph-toast--visible'), ms);
}
