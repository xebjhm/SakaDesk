/**
 * What the poster page shows and cycles through (R4 decisions §2), pure: the sentence and photo
 * of the recap's `sentence` slide (which carries the fan's stored choice), the next sentence or
 * photo of the payload's lists, the photo the page opens on, where a shown item sits in its list,
 * and the body of a stored choice.
 */
import type { RecapChoiceBody } from '../../api';
import type { RecapPayload, RecapPhoto, RecapPhrase, RecapSentence } from '../api';
import type { PosterFit } from './fitPoster';

/** A poster sentence: one of her lines, or her phrase (phrase mode; it belongs to no message). */
export type PosterSentence = RecapSentence | RecapPhrase;

/** The same sentence: the same message and the same text (a message can give several sentences). */
export function sameSentence(a: PosterSentence, b: PosterSentence): boolean {
    return a.message_id === b.message_id && a.text === b.text;
}

/** The same photo: the same message in the same room (message ids are per room). */
export function samePhoto(a: RecapPhoto, b: RecapPhoto): boolean {
    return a.message_id === b.message_id && a.member_path === b.member_path;
}

/**
 * The `sentence` slide's sentence and photo (the fan's choice is applied there), and her phrase's
 * count in phrase mode (else null). A payload without the slide (hand-built) falls back to the
 * poster's first sentence and photo.
 */
export function slideSentence(recap: RecapPayload): { sentence: PosterSentence; photo: RecapPhoto; phraseCount: number | null } {
    const slide = recap.slides.find((s) => s.key === 'sentence');
    if (slide && slide.key === 'sentence') {
        const data = slide.data;
        return { sentence: data.sentence, photo: data.photo, phraseCount: data.mode === 'phrase' ? data.phrase_count : null };
    }
    return { sentence: recap.poster!.sentences[0], photo: recap.poster!.photos[0], phraseCount: null };
}

const isSentence = (s: PosterSentence): s is RecapSentence => s.message_id !== null;

/**
 * The sentence after `shown` in `list`, wrapping around and skipping her phrase (it cannot be
 * stored as a choice); from the first entry when `shown` is not in the list. Null when the list
 * holds no other sentence.
 */
export function nextSentence(list: readonly PosterSentence[], shown: PosterSentence): RecapSentence | null {
    const at = list.findIndex((s) => sameSentence(s, shown));
    for (let step = 1; step <= list.length; step += 1) {
        const candidate = list[(at + step) % list.length];
        if (isSentence(candidate) && !sameSentence(candidate, shown)) return candidate;
    }
    return null;
}

/** The photo after `shown` in `list`, wrapping around; the first when `shown` is not in the list. */
export function nextPhoto(list: readonly RecapPhoto[], shown: RecapPhoto): RecapPhoto {
    const at = list.findIndex((p) => samePhoto(p, shown));
    return list[(at + 1) % list.length];
}

/**
 * The photo the poster opens on (spec §8.2): the slide's photo when the fan chose it; else the
 * first of the poster's photos whose full-bleed fit is vertical and clear of her face, else the
 * first that is clear, else the first.
 */
export function openingPhoto(recap: RecapPayload, fitOf: (p: RecapPhoto) => PosterFit): RecapPhoto {
    if (recap.poster!.chosen.photo) return slideSentence(recap).photo;
    const photos = recap.poster!.photos;
    const fits = photos.map((p) => ({ p, fit: fitOf(p) }));
    return (fits.find(({ fit }) => fit.mode === 'vertical' && !fit.coversFace)
        ?? fits.find(({ fit }) => !fit.coversFace)
        ?? fits[0]).p;
}

/** `shown`'s 1-based place in `list`, or null when it is not there (the fan's pick). */
export function counterIndex<T>(list: readonly T[], shown: T, same: (a: T, b: T) => boolean): number | null {
    const at = list.findIndex((item) => same(item, shown));
    return at < 0 ? null : at + 1;
}

/** The `PUT …/choice` body: each part the message it names, or null for the app's pick. */
export function choiceBody(photo: RecapPhoto | null, sentence: RecapSentence | null): RecapChoiceBody {
    return {
        photo: photo ? { member_path: photo.member_path, message_id: photo.message_id } : null,
        sentence: sentence ? { member_path: sentence.member_path, message_id: sentence.message_id, text: sentence.text } : null,
    };
}
