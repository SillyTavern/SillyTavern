/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { describe, expect, test } from '@jest/globals';
import { searchItems } from '../public/scripts/tool-search.js';

const ITEMS = [
    { names: 'get_weather Weather', description: 'Returns data for a city', details: 'location Choose city Chicago' },
    { names: 'getTinyImage', description: 'Returns a small picture for the user' },
    { names: 'trigger-resource-update', description: 'Sends the current state up to the server' },
    { names: 'simulate-research', description: 'Looks into a topic for the user and returns a report' },
    { names: 'tides', description: '查询今天的潮汐' },
];
const find = (query, limit = 10) => searchItems(ITEMS, query, limit).map(item => item.names.split(' ')[0]);

describe('The search for tools', () => {
    test.each([
        ['filler words', 'Can you look up the current weather for me?', ['get_weather']],
        ['words of the parameters', 'Chicago', ['get_weather']],
        ['another form of a word', 'images', ['getTinyImage']],
        ['the start of a word', 'pic art', ['getTinyImage']],
        ['only filler words', 'find a tool for this', []],
        ['a language without spaces', '潮汐', ['tides']],
        ['nothing', '', []],
    ])('finds only what fits, with %s', (_, query, names) => {
        expect(find(query)).toEqual(names);
    });

    test('puts the best first, and leaves out what fits much worse', () => {
        expect(find('report research user')).toEqual(['simulate-research']);
        expect(find('picture report')).toEqual(['getTinyImage', 'simulate-research']);
        expect(find('picture report', 1)).toEqual(['getTinyImage']);
    });

    test('works without items', () => {
        expect(searchItems([], 'weather', 10)).toEqual([]);
    });
});
