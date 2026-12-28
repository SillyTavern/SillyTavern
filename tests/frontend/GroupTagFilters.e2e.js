import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('group tag filters use the group being edited', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { characters } = await import('/script.js');
        const { groups } = await import('/scripts/group-chats.js');
        const { tags, tag_map, applyTagsOnGroupSelect } = await import('/scripts/tags.js');
        const member = { avatar: 'group-tag-test-member.png', name: 'Test Member' };
        const candidate = { avatar: 'group-tag-test-candidate.png', name: 'Test Candidate' };
        const group = { id: '9999999999999', members: [member.avatar] };
        const memberTag = { id: 'group-tag-test-member', name: 'AA Test Member', folder_type: 'NONE', filter_state: 'undefined', sort_order: -2 };
        const candidateTag = { id: 'group-tag-test-candidate', name: 'AB Test Candidate', folder_type: 'NONE', filter_state: 'undefined', sort_order: -1 };
        const getTagState = (selector, tag) => {
            const chip = document.querySelector(`${selector} .tag[id="${tag.id}"]`);
            return chip ? !chip.classList.contains('tag-absent') : null;
        };
        characters.push(member, candidate);
        groups.push(group);
        tags.push(memberTag, candidateTag);
        tag_map[member.avatar] = [memberTag.id];
        tag_map[candidate.avatar] = [candidateTag.id];
        tag_map[group.id] = [];
        try {
            // The group editor can render before the active chat group changes.
            applyTagsOnGroupSelect(group.id);
            const members = '#rm_group_members_header ~ .rm_tag_controls .rm_tag_filter';
            const candidates = '#rm_group_add_members_header ~ .rm_tag_controls .rm_tag_filter';
            return [getTagState(members, memberTag), getTagState(members, candidateTag),
                getTagState(candidates, memberTag), getTagState(candidates, candidateTag)];
        } finally {
            tags.splice(tags.indexOf(memberTag), 1);
            tags.splice(tags.indexOf(candidateTag), 1);
            groups.splice(groups.indexOf(group), 1);
            characters.splice(characters.indexOf(member), 1);
            characters.splice(characters.indexOf(candidate), 1);
            delete tag_map[member.avatar];
            delete tag_map[candidate.avatar];
            delete tag_map[group.id];
        }
    });
    expect(result).toEqual([true, false, false, true]);
});

test('tag filters retain AND, exclusion and folder behavior', async ({ page }) => {
    const ids = await page.evaluate(async () => {
        const { FilterHelper, FILTER_TYPES } = await import('/scripts/filters.js');
        const { tag_map } = await import('/scripts/tags.js');
        const rows = [
            { type: 'character', id: 0, item: { avatar: 'test-tag-both.png' } },
            { type: 'character', id: 1, item: { avatar: 'test-tag-one.png' } },
            { type: 'character', id: 2, item: { avatar: 'test-tag-excluded.png' } },
            { type: 'tag', id: 'test-tag-folder', item: {} },
        ];
        tag_map[rows[0].item.avatar] = ['a', 'b'];
        tag_map[rows[1].item.avatar] = ['a'];
        tag_map[rows[2].item.avatar] = ['a', 'b', 'c'];
        try {
            const helper = new FilterHelper(() => {});
            helper.setFilterData(FILTER_TYPES.TAG, { selected: ['a', 'b'], excluded: ['c'] }, true);
            return helper.tagFilter(rows).map(row => row.id);
        } finally {
            for (const row of rows.slice(0, 3)) {
                delete tag_map[row.item.avatar];
            }
        }
    });
    expect(ids).toEqual([0, 'test-tag-folder']);
});
