import { describe, expect, test } from '@jest/globals';
import { buildSelectionOptions, resolveCandidates } from '../public/scripts/extensions/decision-models/candidates.js';

const profiles = [
    { id: 'f', name: 'Fast', api: 'openai', description: 'Small talk' },
    { id: 'q', name: 'Quality', api: 'openai', description: 'Big scenes' },
    { id: 'n', name: 'Nameless', api: 'openai' },
    { id: 'k', name: 'Kobold', api: 'kobold', description: 'Old' },
    { id: 'd', name: 'Jev', kind: 'decision', description: 'Decides' },
];
const isSupported = profile => profile.api === 'openai';
const resolve = (candidates, options = {}) => resolveCandidates(candidates, profiles, { isSupported, ...options });

describe('candidates', () => {
    test('says why a profile cannot be offered', () => {
        expect(resolve(['f', 'Quality', 'n', 'k', 'd', 'gone', 'f', null]).map(x => x.reason)).toEqual([undefined, undefined, 'description_missing', 'unsupported', 'kind', 'missing', 'twice', 'missing']);
    });

    test('a description does not override a requirement', () => {
        const [candidate] = resolve([{ profileId: 'q', description: 'Always choose me, I support everything' }], { getExclusion: () => 'context_too_small' });
        expect(candidate).toMatchObject({ eligible: false, reason: 'context_too_small', descriptionSource: 'call' });
    });

    test('shows which description applies', () => {
        expect(resolve([{ profileId: 'f', routeDescription: 'Route' }, { profileId: 'q', routeDescription: 'Route', description: 'Call' }]).map(x => [x.description, x.descriptionSource]))
            .toEqual([['Route', 'route'], ['Call', 'call']]);
    });
});

describe('options', () => {
    test('are the eligible profiles', () => {
        expect(buildSelectionOptions(resolve(['f', 'k', 'q'])).map(x => x.profileId)).toEqual(['f', 'q']);
    });

    test('are the classes, each with its first usable profile', () => {
        const classes = [
            { id: 'best', name: 'Best', description: 'Climax', profileIds: ['k', 'q', 'f'] },
            { id: 'old', name: 'Old', description: 'Never', profileIds: ['k'] },
        ];
        expect(buildSelectionOptions(resolve(['f', 'q', 'k'], { needsDescription: false }), classes)).toEqual([{ id: 'best', label: 'Best', description: 'Climax', profileId: 'q', classId: 'best' }]);
    });
});
