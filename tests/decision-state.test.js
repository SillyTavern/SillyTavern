import { describe, expect, test } from '@jest/globals';
import { fitMessages, shorten } from '../public/scripts/extensions/decision-models/state.js';

const message = (text, speaker = 'A') => ({ speaker, text });

describe('messages of a decision', () => {
    test('keeps the order and everything that fits', () => {
        const list = [message('1'), message('2'), message('3')];
        expect(fitMessages(list, 3)).toEqual(list);
        expect(list.map(x => x.text)).toEqual(['1', '2', '3']);
    });

    test('leaves out older messages as a whole', () => {
        expect(fitMessages([message('old one'), message('bb'), message('cc')], 5).map(x => x.text)).toEqual(['bb', 'cc']);
    });

    test('keeps the end of a newest message that is too long', () => {
        expect(fitMessages([message('a'), message('start end', 'B')], 3)).toEqual([message('end', 'B')]);
    });

    test('works without messages', () => {
        expect(fitMessages([], 10)).toEqual([]);
    });
});

test('shortens a text at the end of a word', () => {
    expect(shorten(' short ', 10)).toBe('short');
    expect(shorten('one two three', 9)).toBe('one two…');
    expect(shorten('abcdefghijkl', 5)).toBe('abcde…');
});
