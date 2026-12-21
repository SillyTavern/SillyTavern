/** @typedef {import('./catalog.js').LibraryTag} LibraryTag */

const purpose = (color, name, description, ...words) => ({ name, description, group: 'purpose', color, color2: '#ffffff', words });
const uses = (name, description, ...words) => ({ name, description, group: 'uses', color: '', color2: '', words });

/**
 * Tags for the built-in extensions, so they have some without any list.
 * A list can bring its own and change how these look.
 * @type {Record<string, LibraryTag>}
 */
export const DEFAULT_TAGS = {
    memory: purpose('#285183', 'Memory', 'Long-term memory and summaries', 'summary', 'summarize', 'context', 'recall', 'lorebook', 'rag', 'vector'),
    appearance: purpose('#73385c', 'Appearance', 'Themes and layout', 'theme', 'layout', 'style', 'ui'),
    scenes: purpose('#603f76', 'Scenes', 'Sprites, models and backgrounds', 'visual novel', 'sprite', 'background', 'avatar', 'live2d', 'vrm'),
    characters: purpose('#7c373a', 'Characters', 'Creating and managing characters', 'card', 'persona', 'group'),
    audio: purpose('#005f60', 'Audio', 'Speech, music and sounds', 'voice', 'speech', 'sound', 'music', 'tts', 'stt'),
    images: purpose('#165f38', 'Images', 'Image generation and captions', 'picture', 'photo', 'caption', 'vision'),
    guidance: purpose('#704500', 'Guidance', 'Guiding replies and the story', 'steer', 'direct', 'objective', 'plot'),
    prompt: purpose('#005879', 'Prompt', 'Prompt, tokens and API settings', 'token', 'sampler', 'temperature', 'connection', 'debug'),
    scripting: purpose('#49570d', 'Scripting', 'Scripts and automation', 'script', 'automation', 'button', 'stscript'),
    chats: purpose('#00604d', 'Chats', 'Chat management and translation', 'message', 'translate', 'history', 'folder'),
    connected: purpose('#464883', 'Connected', 'Web search, notifications and devices', 'web', 'search', 'internet', 'notification', 'device'),
    games: purpose('#793c1f', 'Games', 'Games and dice', 'play', 'dice', 'roll'),
    commands: uses('/Commands', 'Adds slash commands', 'stscript'),
    macros: uses('Macros', 'Adds macros'),
    'function-tools': uses('Function tools', 'Adds function tools for the model', 'tool calling'),
    'wand-menu': uses('Wand menu', 'Adds an entry to the wand menu'),
    'changes-prompt': uses('Changes prompt', 'Reads or changes the prompt'),
    'own-requests': uses('Own requests', 'Sends additional requests to a model'),
    'world-info': uses('World Info', 'Reads or changes World Info', 'lorebook'),
    'interface-only': uses('Interface only', 'Affects only the interface'),
};
