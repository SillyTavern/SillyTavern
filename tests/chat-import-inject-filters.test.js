import { beforeAll, describe, test, expect } from '@jest/globals';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so the module imports without a config file.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

/** @type {import('../src/endpoints/chats.js')} */
let chats;

beforeAll(async () => {
    chats = await import('../src/endpoints/chats.js');
});

const message = JSON.stringify({ name: 'Char', is_user: false, mes: 'Hello', send_date: '2026-01-01T00:00:00.000Z' });

describe('removeInjectFilters', () => {
    test('removes stored filters and keeps the injections', () => {
        const header = {
            user_name: 'User',
            character_name: 'Char',
            chat_metadata: {
                integrity: 'abc',
                script_injects: {
                    first: { value: 'First', position: 1, depth: 4, scan: false, role: 0, filter: '{: /pass true :}' },
                    second: { value: 'Second', position: 1, depth: 2, scan: true, role: 1, filter: null },
                    third: { value: 'Third', position: 0, depth: 4, scan: false, role: 0 },
                },
            },
        };
        const data = [JSON.stringify(header), message].join('\n');

        const [headerLine, ...rest] = chats.removeInjectFilters(data).split('\n');
        const result = JSON.parse(headerLine);

        expect(rest).toEqual([message]);
        expect(result.chat_metadata.integrity).toBe('abc');
        expect(result.chat_metadata.script_injects).toEqual({
            first: { value: 'First', position: 1, depth: 4, scan: false, role: 0 },
            second: { value: 'Second', position: 1, depth: 2, scan: true, role: 1 },
            third: { value: 'Third', position: 0, depth: 4, scan: false, role: 0 },
        });
    });

    test('keeps chats without stored filters byte-identical', () => {
        const withoutFilters = [
            JSON.stringify({ chat_metadata: { script_injects: { a: { value: 'A', position: 1, depth: 4 } } } }),
            message,
        ].join('\r\n');
        const withoutInjects = [JSON.stringify({ user_name: 'User', chat_metadata: {} }), message].join('\n');

        expect(chats.removeInjectFilters(withoutFilters)).toBe(withoutFilters);
        expect(chats.removeInjectFilters(withoutInjects)).toBe(withoutInjects);
    });

    test('handles single-line, empty and unparseable input', () => {
        const singleLine = JSON.stringify({ chat_metadata: { script_injects: { a: { value: 'A', filter: '{: :}' } } } });

        expect(JSON.parse(chats.removeInjectFilters(singleLine))).toEqual({ chat_metadata: { script_injects: { a: { value: 'A' } } } });
        expect(chats.removeInjectFilters('')).toBe('');
        expect(chats.removeInjectFilters('not json\nmore')).toBe('not json\nmore');
    });
});
