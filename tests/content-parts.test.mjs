import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
    contentPartsToOpenAiWire,
    hasMediaParts,
    messageToContentParts,
    normalizeToolResult,
    setMessageContentParts,
} from '../public/scripts/content-parts.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(path.resolve(process.cwd(), 'default/config.yaml'));

const {
    convertClaudeMessages,
    convertGooglePrompt,
    embedOpenRouterMedia,
    postProcessPrompt,
    PROMPT_PROCESSING_TYPE,
} = await import('../src/prompt-converters.js');

const TINY_PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=';
const TINY_WAV_DATA_URI = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

test('legacy mes + extra.media[] projects cleanly and ignores GALLERY display truncation', () => {
    const legacy = {
        mes: 'Compare these two:',
        extra: {
            media_display: 'gallery',
            media_index: 0,
            media: [
                { url: TINY_PNG_DATA_URI, type: 'image', title: 'one' },
                { url: '/user/images/two.png', type: 'image', title: 'two' },
                { url: '/user/images/skip.png', type: 'image', title: 'skip', send_to_model: false },
            ],
        },
    };
    const parts = messageToContentParts(legacy, { forModel: true });
    assert.deepEqual(parts.filter((p) => p.type === 'image').map((p) => p.title), ['one', 'two']);
});

test('canonical extra.content_parts preserves swipe sync and legacy replay without changing .jsonl layout', () => {
    const msg = {
        mes: 'Swipe 0',
        swipes: ['Swipe 0', 'Swipe 1'],
        swipe_id: 1,
        swipe_info: [{ extra: {} }, { extra: {} }],
        extra: {},
    };
    setMessageContentParts(msg, [
        { type: 'text', text: 'Swipe 1' },
        { type: 'image', url: TINY_PNG_DATA_URI, title: 'fig1' },
    ]);
    msg.swipes[1] = msg.mes;
    msg.swipe_info[1].extra = structuredClone(msg.extra);

    msg.swipe_id = 0;
    msg.mes = msg.swipes[0];
    msg.extra = structuredClone(msg.swipe_info[0].extra);
    assert.equal(hasMediaParts(messageToContentParts(msg)), false);

    msg.swipe_id = 1;
    msg.mes = msg.swipes[1];
    msg.extra = structuredClone(msg.swipe_info[1].extra);
    const restored = messageToContentParts(msg, { forModel: true });
    assert.equal(restored.length, 2);
    assert.equal(restored[1].title, 'fig1');
});

test('multimodal tool results stay chronological across OpenAI, Claude, Gemini, and mergeMessages', () => {
    const toolRes = normalizeToolResult({
        summary: 'Generated chart.',
        parts: [{ type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } }],
    });
    assert.equal(toolRes.text, 'Generated chart.');
    assert.equal(toolRes.hasMedia, true);

    const names = { charName: 'Assistant', userName: 'User', groupNames: [], startsWithGroupName: () => false };
    const wire = [
        { role: 'user', content: 'Plot y=x.' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'plot', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'tc1', content: contentPartsToOpenAiWire(toolRes.parts) },
    ];

    const claude = convertClaudeMessages(structuredClone(wire), '', true, true, names);
    const tr = claude.messages.find((m) => m.content.some((b) => b.type === 'tool_result')).content[0];
    assert.equal(tr.content[1].type, 'image');
    assert.equal(tr.content[1].source.media_type, 'image/png');

    const gem = convertGooglePrompt(structuredClone(wire), 'gemini-2.5-pro', true, names);
    const gemTool = gem.contents.find((c) => c.parts.some((p) => p.functionResponse));
    assert.ok(gemTool.parts.some((p) => p.inlineData?.mimeType === 'image/png'));

    const merged = postProcessPrompt([
        { role: 'user', content: [{ type: 'text', text: 'A' }, { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } }] },
        { role: 'user', content: [{ type: 'text', text: 'B' }, { type: 'document', url: 'data:application/pdf;base64,JVBERi0=' }] },
    ], PROMPT_PROCESSING_TYPE.MERGE, names);
    assert.equal(merged.length, 1);
    assert.ok(merged[0].content.some((p) => p.type === 'input_audio'));
    assert.ok(merged[0].content.some((p) => p.type === 'document'));

    const orAudio = [{ role: 'user', content: [{ type: 'audio_url', audio_url: { url: TINY_WAV_DATA_URI } }] }];
    embedOpenRouterMedia(orAudio);
    assert.equal(orAudio[0].content[0].type, 'input_audio');
});
