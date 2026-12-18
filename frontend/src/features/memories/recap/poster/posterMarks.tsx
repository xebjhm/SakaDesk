/**
 * The marks a poster's translated lines carry: private-use characters standing in for the nickname
 * and the group, so each can be wrapped in its own `lang="ja"` span (the group and the nickname are
 * Japanese text in every locale). Kept apart from `PosterFoot.tsx` so that file exports only its
 * component.
 */
import React from 'react';
import { getServiceDisplayName } from '../../../../data/services';

/** Private-use marks standing in for the nickname and the group in a translated line, so each can be wrapped. */
export const NICK_MARK = '\uE000';
export const GROUP_MARK = '\uE001';

/** `text` with each mark replaced by its node (the strings around them kept as they are). */
export function withMarks(text: string, marks: Record<string, React.ReactNode>): React.ReactNode[] {
    return text.split(/([\uE000\uE001])/u).filter((part) => part !== '')
        .map((part, i) => <React.Fragment key={i}>{part in marks ? marks[part] : part}</React.Fragment>);
}

/** The group's name as a translated line's `group` part (Japanese text). */
export const groupMark = (serviceId: string) => ({ [GROUP_MARK]: <span lang="ja">{getServiceDisplayName(serviceId)}</span> });
