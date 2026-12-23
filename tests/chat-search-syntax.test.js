import { describe, expect, test } from '@jest/globals';
import { CHAT_SEARCH_OPERATORS, getOperatorTokenAt, isOperatorPrefix } from '../public/scripts/chat-search-syntax.js';

describe('CHAT_SEARCH_OPERATORS', () => {
    test('lists the search scope operators in order', () => {
        expect(CHAT_SEARCH_OPERATORS.map(operator => operator.name)).toEqual(['target:content', 'target:title']);
    });
});

describe('getOperatorTokenAt', () => {
    test('returns the word under a cursor at the end of the text', () => {
        expect(getOperatorTokenAt('dragon targ', 11)).toBe('targ');
    });

    test('returns the part of a token before the cursor', () => {
        expect(getOperatorTokenAt('target:title dragon', 6)).toBe('target');
    });

    test('returns an empty string when the text is empty or the cursor is at the start', () => {
        expect(getOperatorTokenAt('', 0)).toBe('');
        expect(getOperatorTokenAt('dragon', 0)).toBe('');
    });

    test('returns an empty string after whitespace', () => {
        expect(getOperatorTokenAt('dragon ', 7)).toBe('');
        expect(getOperatorTokenAt('dragon  targ', 7)).toBe('');
    });

    test('a token ends at the last quote, so phrase text is its own token', () => {
        expect(getOperatorTokenAt('say "cat', 9)).toBe('cat');
        expect(getOperatorTokenAt('say "', 5)).toBe('');
    });

    test('keeps the exclusion marker inside the token', () => {
        expect(getOperatorTokenAt('dragon -target', 14)).toBe('-target');
    });

    test('clamps a cursor past the end of the text', () => {
        expect(getOperatorTokenAt('dragon', 99)).toBe('dragon');
    });
});

describe('isOperatorPrefix', () => {
    test('matches partial and full operator names', () => {
        expect(isOperatorPrefix('t')).toBe(true);
        expect(isOperatorPrefix('targ')).toBe(true);
        expect(isOperatorPrefix('target:')).toBe(true);
        expect(isOperatorPrefix('target:title')).toBe(true);
    });

    test('ignores letter case', () => {
        expect(isOperatorPrefix('TARGET:C')).toBe(true);
    });

    test('treats the empty string as a prefix of every operator', () => {
        expect(isOperatorPrefix('')).toBe(true);
    });

    test('rejects words that are not operator prefixes', () => {
        expect(isOperatorPrefix('dragon')).toBe(false);
        expect(isOperatorPrefix('target:x')).toBe(false);
        expect(isOperatorPrefix('-target')).toBe(false);
    });
});
