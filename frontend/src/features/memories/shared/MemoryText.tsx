import React from 'react';
import { useTranslation } from '../../../i18n';
import { maskedNickname } from './nicknameMask';
import { cn } from '../../../utils/classnames';
import { useNickname } from './useNickname';
import { splitNickname } from '../../messages/utils/nickname';

/** The nickname underline (the names view). */
const UNDERLINE = 'underline decoration-accent underline-offset-4';

interface MemoryTextProps {
    /** Her raw words, `%%%` / `％％％` kept. */
    text: string;
    /** Overrides the Memories nickname (`useNickname`); blank counts as none. */
    nickname?: string;
    /** Underline each replaced nickname (the names view). */
    underlineNickname?: boolean;
    className?: string;
    as?: 'p' | 'span' | 'div';
}

/** Push a node, joining it onto a preceding string so a text run stays one DOM text node. */
function push(out: React.ReactNode[], node: React.ReactNode): void {
    const last = out.length - 1;
    if (typeof node === 'string' && last >= 0 && typeof out[last] === 'string') out[last] = `${out[last] as string}${node}`;
    else if (node !== '') out.push(node);
}

/**
 * Her words as she wrote them: `lang="ja"`, line breaks kept (`whitespace-pre-wrap`) and long
 * runs wrapped (`break-words`), the nickname placeholder replaced with the fan's nickname
 * (`replaceNickname` semantics), each replacement optionally underlined. Without a nickname the
 * placeholder shows 『＊＊＊』.
 */
export const MemoryText: React.FC<MemoryTextProps> = ({
    text, nickname, underlineNickname = false, className, as = 'p',
}) => {
    const { t } = useTranslation();
    const fromContext = useNickname();
    const own = nickname !== undefined ? (nickname.trim() ? nickname : undefined) : fromContext;
    const name = own ?? maskedNickname(t);
    const Tag = as;
    const body: React.ReactNode[] = [];
    let key = 0;
    for (const part of splitNickname(text)) {
        if (part.placeholder) {
            push(body, underlineNickname ? <span key={key++} className={UNDERLINE}>{name}</span> : name);
            continue;
        }
        push(body, part.text);
    }
    return (
        <Tag data-testid="memory-text" lang="ja" className={cn('whitespace-pre-wrap break-words', className)}>
            {body}
        </Tag>
    );
};
