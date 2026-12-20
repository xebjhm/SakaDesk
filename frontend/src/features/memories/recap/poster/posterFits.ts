/**
 * The poster's two fits from one input, so the columns are made in one place only: her text cut
 * into columns by `vsplit` for the nickname as drawn ({@link posterNickname}: the nickname when
 * shown or when it is the fallback word, else '', a hidden one being drawn, and so measured, as
 * the mask), rows packed from those columns, and `fitPoster` / `fitPaper` placing them. Both fits
 * carry the lines they were fitted for (`fit.lines`, `paper.lines`), and `PosterView` draws
 * exactly those. Each fit says whether it holds her words whole (`fits`), and `shownLayout` turns
 * that into the layout drawn. Blur is not an input: it never moves the text. Pure: the caller
 * passes the measurer (`useMeasure(posterNickname(input))` in the app, `estimateMeasure` in
 * tests).
 */
import { vsplit } from '../slides/kit/vsplit';
import { fitPaper, fitPoster, packRows, type Measure, type PaperFit, type PosterFit, type PosterPhotoGeometry } from './fitPoster';

/** The poster's layouts: full-bleed (the photo fills it) and paper (a photo box beside ink text). */
export const POSTER_LAYOUTS = ['full', 'paper'] as const;
export type PosterLayout = (typeof POSTER_LAYOUTS)[number];

/**
 * The layout the poster is drawn in: the one asked for, but paper only while its block holds her
 * sentence whole (`paper.fits`); otherwise full-bleed. The one place this is decided: the page's
 * preview and export copy, its note and its log, and the gallery all read it.
 */
export function shownLayout(layout: PosterLayout, paper: Pick<PaperFit, 'fits'>): PosterLayout {
    return layout === 'paper' && !paper.fits ? 'full' : layout;
}

export interface PosterFitsInput {
    photo: PosterPhotoGeometry;
    /** Her words, placeholder kept. */
    text: string;
    /** The word drawn for the fan: their nickname, or the fallback word when they set none. */
    nickname: string;
    showNickname: boolean;
    /**
     * `nickname` is the story's fallback word (the fan set no nickname): there is nothing private
     * to mask, so it is drawn whatever `showNickname` says, and the foot has no "with" line.
     */
    nicknameFallback?: boolean;
}

type NicknameInput = Pick<PosterFitsInput, 'nickname' | 'showNickname' | 'nicknameFallback'>;

/**
 * The nickname as the poster draws it, and as its measurer must measure it: '' (the mask) when
 * hidden; the fallback word is never hidden.
 */
export function posterNickname(input: NicknameInput): string {
    return input.showNickname || input.nicknameFallback ? input.nickname : '';
}

/** The nickname the foot's "with" line names: the drawn one, but never the fallback word (''). */
export function posterWithNickname(input: NicknameInput): string {
    return input.nicknameFallback ? '' : posterNickname(input);
}

/** The full-bleed and paper fits of `input`, both from the same columns. */
export function posterFits(input: PosterFitsInput, measure: Measure): { fit: PosterFit; paper: PaperFit } {
    const nick = posterNickname(input);
    const columns = vsplit(input.text, nick).lines;
    return {
        fit: fitPoster(input.photo, columns, (size) => packRows(columns, size, nick), measure),
        paper: fitPaper(input.photo, columns, measure),
    };
}
