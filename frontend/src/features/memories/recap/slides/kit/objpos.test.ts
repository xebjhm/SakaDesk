import { describe, it, expect } from 'vitest';
import type { RecapPhoto } from '../../api';
import { isLandscape, objectPosition, objectPositionAt } from './objpos';

const photo = (over: Partial<RecapPhoto> = {}): RecapPhoto => ({
    message_id: 1, member_path: 'm', media_url: '/x.jpg', date: '2026-05-01', w: 2000, h: 1000,
    face: null, is_her: null, favorited: false, ...over,
});

describe('objectPosition (Ref §B "objpos")', () => {
    it('falls back to 50% 25% without a face or a size', () => {
        expect(objectPosition(photo(), 1280, 800)).toBe('50% 25%');
        expect(objectPosition(photo({ w: null, face: { x: 0.4, y: 0.2, w: 0.2, h: 0.2 } }), 1280, 800)).toBe('50% 25%');
        expect(objectPosition(photo({ h: null, face: { x: 0.4, y: 0.2, w: 0.2, h: 0.2 } }), 1280, 800)).toBe('50% 25%');
    });

    it('centres a centred face and gives 0% on the axis without overflow', () => {
        // s = 0.8 -> 1600 x 800: x overflows by 320, y not at all.
        expect(objectPosition(photo({ face: { x: 0.45, y: 0.2, w: 0.1, h: 0.2 } }), 1280, 800)).toBe('50% 0%');
    });

    it('clamps a face at the left or right edge to 0% / 100%', () => {
        expect(objectPosition(photo({ face: { x: 0.05, y: 0.2, w: 0.1, h: 0.2 } }), 1280, 800)).toBe('0% 0%');
        expect(objectPosition(photo({ face: { x: 0.85, y: 0.2, w: 0.1, h: 0.2 } }), 1280, 800)).toBe('100% 0%');
    });

    it('clamps a face at the top or bottom edge to 0% / 100%', () => {
        // Portrait 1000 x 2000 in 1280 x 800: s = 1.28 -> 1280 x 2560, y overflows by 1760, x not at all.
        expect(objectPosition(photo({ w: 1000, h: 2000, face: { x: 0.45, y: 0, w: 0.1, h: 0.05 } }), 1280, 800)).toBe('0% 0%');
        expect(objectPosition(photo({ w: 1000, h: 2000, face: { x: 0.45, y: 0.9, w: 0.1, h: 0.1 } }), 1280, 800)).toBe('0% 100%');
        expect(objectPosition(photo({ w: 1000, h: 2000, face: { x: 0.45, y: 0.45, w: 0.1, h: 0.1 } }), 1280, 800)).toBe('0% 50%');
    });

    it('puts the face at the requested focus (fx, fy)', () => {
        // Face centre 800 of 1600; focus .34 of 1280 = 435.2 -> offset 364.8 of 320 -> clamped.
        expect(objectPosition(photo({ face: { x: 0.45, y: 0.2, w: 0.1, h: 0.2 } }), 1280, 800, 0.34, 0.42)).toBe('100% 0%');
        // Face centre 0.3 of 1600 = 480; focus .34 -> 44.8 of 320 = 14%.
        expect(objectPosition(photo({ face: { x: 0.25, y: 0.2, w: 0.1, h: 0.2 } }), 1280, 800, 0.34, 0.42)).toBe('14% 0%');
        // Portrait 1000 x 1500 in 600 x 800: s = 0.6 -> 600 x 900; face centre y 360, focus 320 -> 40 of 100.
        expect(objectPosition(photo({ w: 1000, h: 1500, face: { x: 0.4, y: 0.3, w: 0.2, h: 0.2 } }), 600, 800, 0.5, 0.4)).toBe('0% 40%');
    });
});

describe('isLandscape', () => {
    it('is true from w = 1.15 h, and for an unknown size', () => {
        expect(isLandscape(photo({ w: 1150, h: 1000 }))).toBe(true);
        expect(isLandscape(photo({ w: 1149, h: 1000 }))).toBe(false);
        expect(isLandscape(photo({ w: 800, h: 1200 }))).toBe(false);
        expect(isLandscape(photo({ w: null }))).toBe(true);
        expect(isLandscape(photo({ h: null }))).toBe(true);
    });
});

describe('objectPositionAt (a focus point)', () => {
    it('places the point like objectPosition places a face centre', () => {
        const face = { x: 0.45, y: 0.2, w: 0.1, h: 0.2 };
        expect(objectPositionAt(0.5, 0.3, 2000, 1000, 1280, 800)).toBe(objectPosition(photo({ face }), 1280, 800));
        expect(objectPositionAt(0.9, 0.3, 1920, 1080, 560, 800, 0.5, 0.4)).toBe('100% 0%');
        expect(objectPositionAt(0.5, 0.35, 1080, 1920, 560, 800, 0.5, 0.4)).toBe('0% 14.55%');
    });
});
