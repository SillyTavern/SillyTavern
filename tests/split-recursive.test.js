import { describe, expect, jest, test } from '@jest/globals';

const fn = () => jest.fn();
jest.unstable_mockModule('../public/lib.js', () => ({
    moment: fn(), DOMPurify: { sanitize: (s) => s }, Readability: fn(),
    isProbablyReaderable: fn(), lodash: { debounce: (f) => f },
}));
jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ getContext: fn() }));
jest.unstable_mockModule('../public/script.js', () => ({
    animation_duration: 0, characters: [], getRequestHeaders: fn(), processDroppedFiles: fn(),
    this_chid: undefined, user_avatar: '',
}));
jest.unstable_mockModule('../public/scripts/RossAscends-mods.js', () => ({ isMobile: () => false }));
jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ collapseNewlines: (s) => s, power_user: {} }));
jest.unstable_mockModule('../public/scripts/constants.js', () => ({ debounce_timeout: {} }));
jest.unstable_mockModule('../public/scripts/popup.js', () => ({ Popup: {}, POPUP_RESULT: {}, POPUP_TYPE: {} }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandClosure.js', () => ({ SlashCommandClosure: class {} }));
jest.unstable_mockModule('../public/scripts/tags.js', () => ({ getTagsList: fn() }));
jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({ groups: [], selected_group: null }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ getCurrentLocale: () => 'en', t: (s) => s }));
jest.unstable_mockModule('../public/scripts/world-info.js', () => ({ importWorldInfo: fn() }));

const { splitRecursive } = await import('../public/scripts/utils.js');

describe('splitRecursive', () => {
    test('splits into chunks no larger than length', () => {
        expect(splitRecursive('Hello, world!', 3)).toEqual(['Hel', 'lo,', 'wor', 'ld!']);
    });

    test('handles unit-size chunks without recursing forever', () => {
        expect(splitRecursive('abc', 1)).toEqual(['a', 'b', 'c']);
    });

    test('handles a single-character delimiter set with unit chunks', () => {
        expect(splitRecursive('ab', 1, ['\n', ''])).toEqual(['a', 'b']);
    });
});
