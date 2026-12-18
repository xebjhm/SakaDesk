import { describe, it, expect } from 'vitest';
import type { RecapPayload, RecapPhoto, RecapPhrase, RecapSentence } from '../api';
import { recapCase } from '../__fixtures__/v8';
import { POSTER_VARIANTS } from '../__fixtures__/galleryVariants';
import { estimateMeasure } from './fitPoster';
import { posterFits } from './posterFits';
import {
    NO_PHOTO, NO_SENTENCE, choiceBody, counterIndex, nextPhoto, nextSentence, openingPhoto, samePhoto, sameSentence, slideSentence,
} from './posterSelect';

const PATH = '日向坂46/messages/34 空野 ひかり/58 空野 ひかり';

const sentence = (id: number, text: string): RecapSentence => ({
    text, date: '2026-05-24', message_id: id, member_path: PATH, favorited: false,
});
const PHRASE: RecapPhrase = { text: 'おやすみなさい', date: null, message_id: null, member_path: null, favorited: false };
const photo = (id: number, over: Partial<RecapPhoto> = {}): RecapPhoto => ({
    message_id: id, member_path: PATH, media_url: `/m/${id}.jpg`, date: '2026-05-24', w: 2000, h: 1000,
    face: null, is_her: null, favorited: false, ...over,
});

/** The fits as the page builds them, with the em estimate. */
const fitOf = (p: RecapPhoto) => posterFits({ photo: p, text: '%%%がいてくれたから、今日もがんばれたよ', nickname: 'ゆき', showNickname: true }, estimateMeasure('ゆき')).fit;

/** `full_final` with its poster photos replaced (the slide photo stays the fixture's). */
function withPhotos(photos: RecapPhoto[], chosenPhoto = false): RecapPayload {
    const r = recapCase('full_final');
    r.poster = { ...r.poster!, photos, chosen: { sentence: false, photo: chosenPhoto } };
    return r;
}

const COVERS = POSTER_VARIANTS['face-large']().photo;
const ROWS = POSTER_VARIANTS['face-wide']().photo;
const VERTICAL = POSTER_VARIANTS['face-left']().photo;

describe('posterSelect', () => {
    it('the fixture photos used below land where the tests expect', () => {
        expect(fitOf(COVERS).coversFace).toBe(true);
        expect(fitOf(ROWS)).toMatchObject({ mode: 'horizontal', coversFace: false });
        expect(fitOf(VERTICAL)).toMatchObject({ mode: 'vertical', coversFace: false });
    });

    it('sameSentence matches on the message and the text; samePhoto on the message and the room', () => {
        expect(sameSentence(sentence(1, 'a'), sentence(1, 'a'))).toBe(true);
        expect(sameSentence(sentence(1, 'a'), sentence(1, 'b'))).toBe(false);
        expect(sameSentence(sentence(1, 'a'), sentence(2, 'a'))).toBe(false);
        expect(sameSentence(PHRASE, { ...PHRASE })).toBe(true);
        expect(samePhoto(photo(1), photo(1, { media_url: '/other.jpg' }))).toBe(true);
        expect(samePhoto(photo(1), photo(1, { member_path: 'other room' }))).toBe(false);
        expect(samePhoto(photo(1), photo(2))).toBe(false);
    });

    it('nextSentence wraps around, skips phrases, and is null for a phrase-only list', () => {
        const list = [sentence(1, 'a'), PHRASE, sentence(2, 'b'), sentence(3, 'c')];
        expect(nextSentence(list, list[0])).toEqual(list[2]);
        expect(nextSentence(list, list[2])).toEqual(list[3]);
        expect(nextSentence(list, list[3])).toEqual(list[0]);
        expect(nextSentence(list, PHRASE)).toEqual(list[2]);
        expect(nextSentence([PHRASE], PHRASE)).toBeNull();
        // A single sentence has no other one to show.
        expect(nextSentence([sentence(1, 'a')], sentence(1, 'a'))).toBeNull();
    });

    it('starts from the first entry when the shown item is not in the list', () => {
        const list = [PHRASE, sentence(1, 'a'), sentence(2, 'b')];
        expect(nextSentence(list, sentence(9, 'z'))).toEqual(list[1]);
        const photos = [photo(1), photo(2)];
        expect(nextPhoto(photos, photo(9))).toEqual(photos[0]);
    });

    it('nextPhoto wraps around and matches on message_id and member_path', () => {
        const photos = [photo(1), photo(2), photo(3)];
        expect(nextPhoto(photos, photos[0])).toEqual(photos[1]);
        expect(nextPhoto(photos, photos[2])).toEqual(photos[0]);
        // The same id in another room is not in the list: start from the first.
        expect(nextPhoto(photos, photo(2, { member_path: 'other room' }))).toEqual(photos[0]);
    });

    it('openingPhoto: the slide photo when chosen, else the first vertical clear one, else the first clear one, else the first', () => {
        const chosen = withPhotos([COVERS, VERTICAL], true);
        expect(openingPhoto(chosen, fitOf)).toEqual(slideSentence(chosen).photo);
        expect(openingPhoto(withPhotos([COVERS, ROWS, VERTICAL]), fitOf)).toEqual(VERTICAL);
        expect(openingPhoto(withPhotos([COVERS, ROWS]), fitOf)).toEqual(ROWS);
        expect(openingPhoto(withPhotos([COVERS, { ...COVERS, message_id: 1 }]), fitOf)).toEqual(COVERS);
    });

    it('slideSentence reads the sentence slide, and falls back to the poster lists without one', () => {
        const r = recapCase('full_final');
        const slide = slideSentence(r);
        expect(slide.sentence.message_id).toBe(3602);
        expect(slide.photo.message_id).toBe(3506);
        expect(slide.phraseCount).toBeNull();
        const phrase = slideSentence(recapCase('phrase_fallback'));
        expect(phrase.sentence.message_id).toBeNull();
        expect(typeof phrase.phraseCount).toBe('number');
        const bare = { ...r, slides: r.slides.filter((s) => s.key !== 'sentence') };
        const fallback = slideSentence(bare);
        expect(fallback.sentence).toEqual(r.poster!.sentences[0]);
        expect(fallback.photo).toEqual(r.poster!.photos[0]);
        expect(fallback.phraseCount).toBeNull();
    });

    it('counterIndex is 1-based, or null outside the list', () => {
        const photos = [photo(1), photo(2), photo(3)];
        expect(counterIndex(photos, photo(1), samePhoto)).toBe(1);
        expect(counterIndex(photos, photo(3), samePhoto)).toBe(3);
        expect(counterIndex(photos, photo(4), samePhoto)).toBeNull();
    });

    it('choiceBody maps the two parts, null for the app\'s pick', () => {
        expect(choiceBody(null, null)).toEqual({ photo: null, sentence: null });
        expect(choiceBody(photo(5), sentence(7, 'ことば'))).toEqual({
            photo: { member_path: PATH, message_id: 5 },
            sentence: { member_path: PATH, message_id: 7, text: 'ことば' },
        });
        expect(choiceBody(null, sentence(7, 'ことば')).photo).toBeNull();
        expect(choiceBody(photo(5), null).sentence).toBeNull();
    });
});

describe('a poster without the sentence style', () => {
    it('selects nothing and never throws', () => {
        const r = recapCase('full_final');
        r.slides = r.slides.filter((x) => x.key !== 'sentence');
        r.poster = { ...r.poster!, sentences: [], photos: [], styles: ['year_map'], chosen: { sentence: false, photo: false } };
        expect(slideSentence(r).sentence).toEqual(NO_SENTENCE);
        expect(slideSentence(r).photo).toEqual(NO_PHOTO);
        expect(openingPhoto(r, fitOf)).toBe(NO_PHOTO);
        expect(nextPhoto([], NO_PHOTO)).toBe(NO_PHOTO);
    });
});
