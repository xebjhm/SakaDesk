/**
 * Spread on an element that holds message text (a chat bubble's text, a translation, a transcript
 * line, her words in Memories, a favourite's text, a letter, a blog post's body). The page's text
 * cannot be selected (`body { user-select: none }`); `index.css` lets the text of the marked
 * elements be selected, so it can be copied with Ctrl+C, and the message menu's "Copy text"
 * (`copyText.ts`) works on them. For everyone: copying text does not need golden finger.
 * Never spread on a button, a card or a page.
 */
export const MESSAGE_TEXT = { 'data-message-text': '' } as const;

/**
 * Spread on the element that holds several `MESSAGE_TEXT` pieces of one text (a transcript's
 * lines): "Copy text" with nothing selected then copies all of them, one per line.
 */
export const MESSAGE_TEXT_GROUP = { 'data-message-text-group': '' } as const;
