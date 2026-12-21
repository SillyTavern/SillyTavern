import { describe, expect, test } from '@jest/globals';
import { buildOutletMessages, groupOutletFragments, parseOutletKeys, promptFollowsOutlet, resolveOutletFollow } from '../public/scripts/outlet-split.js';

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
        expect(parseOutletKeys('{{ outlet::lore }}')).toEqual(['lore']);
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

describe('resolveOutletFollow', () => {
    test('returns keys and default merge for a relative outlet-only prompt', () => {
        expect(resolveOutletFollow({
            role: 'outlet',
            content: '{{ outlet::aaa }} {{outlet::bbb}}',
            injection_position: 0,
        })).toEqual({
            follows: true,
            keys: ['aaa', 'bbb'],
            merge: true,
            reason: null,
        });
    });

    test('keeps merge off when the prompt disables it', () => {
        expect(resolveOutletFollow({
            role: 'outlet',
            content: '{{outlet::lore}}',
            injection_position: 0,
            outlet_merge: false,
        }).merge).toBe(false);
    });

    test('falls back when content is not only outlet macros', () => {
        expect(resolveOutletFollow({
            role: 'outlet',
            content: 'Lore: {{outlet::lore}}',
            injection_position: 0,
        })).toEqual({
            follows: true,
            keys: null,
            merge: true,
            reason: 'content',
        });
    });

    test('falls back when the prompt is injected in-chat', () => {
        expect(resolveOutletFollow({
            role: 'outlet',
            content: '{{outlet::lore}}',
            injection_position: 1,
        })).toEqual({
            follows: true,
            keys: null,
            merge: true,
            reason: 'position',
        });
    });

    test('does not follow a fixed message role', () => {
        expect(resolveOutletFollow({
            role: 'system',
            content: '{{outlet::lore}}',
            injection_position: 0,
        })).toEqual({
            follows: false,
            keys: null,
            merge: true,
            reason: null,
        });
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

describe('buildOutletMessages', () => {
    test('joins same-role fragments from space-separated outlets with a newline', () => {
        const keys = parseOutletKeys('{{outlet::outlet_example_1}} {{outlet::outlet_example_2}}');
        const outlets = {
            outlet_example_1: [
                { content: 'Outlet-System-aaa', role: 0 },
                { content: 'Outlet-System-bbb', role: 0 },
            ],
            outlet_example_2: [
                { content: 'Outlet-System-BBB', role: 0 },
            ],
        };
        const fragments = keys.flatMap((key) => outlets[key] ?? []);
        const groups = groupOutletFragments(fragments, { merge: true });

        expect(buildOutletMessages(groups, 'jailbreak')).toEqual([
            {
                role: 'system',
                content: 'Outlet-System-aaa\nOutlet-System-bbb\nOutlet-System-BBB',
                identifier: 'jailbreak',
            },
        ]);
    });

    test('keeps grouped content and indexed identifiers when several roles remain', () => {
        const groups = groupOutletFragments([
            { content: 'Outlet-User-aaa', role: 1 },
            { content: 'Outlet-System-aaa', role: 0 },
            { content: 'Outlet-Assistant-aaa', role: 2 },
            { content: 'Outlet-User-bbb', role: 1 },
            { content: 'Outlet-User-BBB', role: 1 },
            { content: 'Outlet-Assistant-BBB', role: 2 },
        ]);

        expect(buildOutletMessages(groups, 'jailbreak')).toEqual([
            { role: 'user', content: 'Outlet-User-aaa', identifier: 'jailbreak:0' },
            { role: 'system', content: 'Outlet-System-aaa', identifier: 'jailbreak:1' },
            { role: 'assistant', content: 'Outlet-Assistant-aaa', identifier: 'jailbreak:2' },
            { role: 'user', content: 'Outlet-User-bbb\nOutlet-User-BBB', identifier: 'jailbreak:3' },
            { role: 'assistant', content: 'Outlet-Assistant-BBB', identifier: 'jailbreak:4' },
        ]);
    });

    test('returns no messages when nothing is activated', () => {
        expect(buildOutletMessages([], 'jailbreak')).toEqual([]);
        expect(buildOutletMessages(null, 'jailbreak')).toEqual([]);
        expect(buildOutletMessages(groupOutletFragments([]), 'jailbreak')).toEqual([]);
    });
});
