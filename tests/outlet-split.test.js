import { describe, expect, test } from '@jest/globals';
import { groupOutletFragments, parseOutletKeys, promptFollowsOutlet } from '../public/scripts/outlet-split.js';

describe('promptFollowsOutlet', () => {
    test('follows an outlet role', () => {
        expect(promptFollowsOutlet({ role: 'outlet' })).toBe(true);
    });

    test('does not follow a fixed message role', () => {
        expect(promptFollowsOutlet({ role: 'system' })).toBe(false);
        expect(promptFollowsOutlet({ role: 'user' })).toBe(false);
        expect(promptFollowsOutlet({ role: 'assistant' })).toBe(false);
        expect(promptFollowsOutlet(null)).toBe(false);
    });
});

describe('parseOutletKeys', () => {
    test('reads one outlet macro and trims the key', () => {
        expect(parseOutletKeys('{{outlet::lore}}')).toEqual(['lore']);
        expect(parseOutletKeys('  {{OUTLET:: lore }}  ')).toEqual(['lore']);
        expect(parseOutletKeys('{{outlet::key}}\n')).toEqual(['key']);
    });

    test('reads several outlet macros in written order', () => {
        expect(parseOutletKeys('{{outlet::aaa}} {{outlet::bbb}}')).toEqual(['aaa', 'bbb']);
        expect(parseOutletKeys('{{outlet::aaa}}\n{{outlet::bbb}}')).toEqual(['aaa', 'bbb']);
        expect(parseOutletKeys('{{outlet::a}}{{outlet::b}}')).toEqual(['a', 'b']);
        expect(parseOutletKeys('{{outlet::a}} {{outlet::a}}')).toEqual(['a', 'a']);
    });

    test('rejects any other content or an empty name', () => {
        expect(parseOutletKeys('hello {{outlet::lore}}')).toBeNull();
        expect(parseOutletKeys('{{outlet::key}} {{char}}')).toBeNull();
        expect(parseOutletKeys('{{outlet::a}} {{outlet::}}')).toBeNull();
        expect(parseOutletKeys('{{outlet::}}')).toBeNull();
        expect(parseOutletKeys('{{outlet::   }}')).toBeNull();
        expect(parseOutletKeys('')).toBeNull();
        expect(parseOutletKeys(null)).toBeNull();
        expect(parseOutletKeys(undefined)).toBeNull();
    });
});

describe('groupOutletFragments', () => {
    const fragments = [
        { content: 'World facts', role: 0 },
        { content: 'More facts', role: 0 },
        { content: 'Remember this', role: 1 },
        { content: 'Reply', role: 2 },
    ];

    test('merges consecutive identical roles in input order', () => {
        expect(groupOutletFragments(fragments)).toEqual([
            { role: 'system', content: 'World facts\nMore facts' },
            { role: 'user', content: 'Remember this' },
            { role: 'assistant', content: 'Reply' },
        ]);
    });

    test('keeps every entry when merge is off', () => {
        expect(groupOutletFragments(fragments, { merge: false })).toEqual([
            { role: 'system', content: 'World facts' },
            { role: 'system', content: 'More facts' },
            { role: 'user', content: 'Remember this' },
            { role: 'assistant', content: 'Reply' },
        ]);
    });

    test('does not regroup the same role across a different role', () => {
        const interleaved = [
            { content: 'first', role: 0 },
            { content: 'ask', role: 1 },
            { content: 'second', role: 0 },
        ];

        expect(groupOutletFragments(interleaved)).toEqual([
            { role: 'system', content: 'first' },
            { role: 'user', content: 'ask' },
            { role: 'system', content: 'second' },
        ]);
    });

    test('treats an unknown role as system and skips empty content', () => {
        expect(groupOutletFragments([
            { content: 'known', role: 0 },
            { content: '', role: 1 },
            { content: 'other', role: 9 },
        ])).toEqual([
            { role: 'system', content: 'known\nother' },
        ]);
    });

    test('returns no groups when nothing is activated', () => {
        expect(groupOutletFragments(null)).toEqual([]);
        expect(groupOutletFragments([])).toEqual([]);
        expect(groupOutletFragments([{ content: '', role: 1 }])).toEqual([]);
    });
});
