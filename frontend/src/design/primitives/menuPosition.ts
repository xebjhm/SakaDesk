/** The size of the view a box is kept inside (the window by default). */
export interface ViewSize {
    innerWidth: number;
    innerHeight: number;
}

/** Top-left of a box placed at (x, y), kept `pad` px inside `view` (default: the window). */
export function clampToViewport(
    x: number,
    y: number,
    size: { width: number; height: number },
    pad = 8,
    view: ViewSize = window,
) {
    return {
        left: Math.max(pad, Math.min(x, view.innerWidth - size.width - pad)),
        top: Math.max(pad, Math.min(y, view.innerHeight - size.height - pad)),
    };
}
