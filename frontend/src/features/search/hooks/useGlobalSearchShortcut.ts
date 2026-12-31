import { useEffect } from 'react';
import { isShortcutLetter } from '../../../utils/shortcutKey';

/**
 * Listens for Cmd+K (Mac) or Ctrl+K (Windows/Linux) keyboard shortcut
 * and invokes the provided callback to open the search modal. Caps Lock and the keyboard layout do
 * not matter (`isShortcutLetter`); with Shift or Alt (AltGr) it is another shortcut or a character.
 */
export function useGlobalSearchShortcut(onOpen: () => void): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isMac = navigator.platform.toUpperCase().includes('MAC');
      const modifier = isMac ? e.metaKey : e.ctrlKey;

      if (modifier && !e.shiftKey && !e.altKey && isShortcutLetter(e, 'k')) {
        e.preventDefault();
        onOpen();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onOpen]);
}
