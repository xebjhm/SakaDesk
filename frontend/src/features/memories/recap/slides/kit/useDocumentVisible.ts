import { useEffect, useState } from 'react';

/** True while the document is visible (`visibilitychange`): a minimised or hidden window is false. */
export function useDocumentVisible(): boolean {
    const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
    useEffect(() => {
        const on = () => setVisible(document.visibilityState !== 'hidden');
        document.addEventListener('visibilitychange', on);
        on();
        return () => document.removeEventListener('visibilitychange', on);
    }, []);
    return visible;
}
