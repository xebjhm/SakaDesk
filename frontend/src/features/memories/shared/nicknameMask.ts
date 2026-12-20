import type { TFunction } from 'i18next';

/**
 * What stands in for the fan's nickname (`%%%` / `％％％`) when it is unset or hidden:
 * `MemoryText` and the day view show the same mask.
 * The views build it with {@link maskedNickname} from `memories.common.nicknameMasked`; its
 * test pins that the result equals this constant.
 */
export const NICKNAME_MASK = '『＊＊＊』';

/**
 * What the year recap draws for the placeholder inside her words when the fan set no nickname:
 * 「あなた」 in every UI language, because it stands in her own Japanese sentence (it is her
 * language, not UI copy). The recap's story, its poster and the poster's picker draw it, and the
 * fitting rules measure it. The app's own sentences name no stand-in word: with a blank nickname
 * the poster foot draws no "with …" line and the personal poster's signature leaves the nickname
 * out. The other Memories pages show {@link NICKNAME_MASK}.
 */
export const HER_YOU = 'あなた';

/** The localized mask in corner brackets, for views that render through i18n. */
export function maskedNickname(t: TFunction): string {
    return `『${t('memories.common.nicknameMasked')}』`;
}

/**
 * The name drawn for `nickname`: the nickname itself, or `mask` when it is unset or blank. The
 * one rule for what stands in a placeholder's place, so text that is measured (the recap kit's
 * fitting) and text that is drawn (`MemoryText`, `HerVertical`) never disagree. `mask` defaults
 * to {@link NICKNAME_MASK}, which equals the localized mask in every locale.
 */
export function shownNickname(nickname: string | undefined, mask: string = NICKNAME_MASK): string {
    return nickname !== undefined && nickname.trim() ? nickname : mask;
}
