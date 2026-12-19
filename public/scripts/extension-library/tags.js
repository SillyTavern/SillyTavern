/** @typedef {import('./catalog.js').LibraryTag} LibraryTag */

const purpose = (color, name, description, ...words) => ({ name, description, group: 'purpose', color, color2: '#ffffff', words });
const uses = (name, description, ...words) => ({ name, description, group: 'uses', color: '', color2: '', words });

/**
 * Tags for the built-in extensions, so they have some without any list.
 * A list can bring its own and change how these look.
 * @type {Record<string, LibraryTag>}
 */
export const DEFAULT_TAGS = {
    memory: purpose('#285183', 'Memory', 'Remember a long story', 'summary', 'summarize', 'context', 'recall', 'lorebook', 'rag', 'vector'),
    appearance: purpose('#73385c', 'Appearance', 'Change how SillyTavern looks', 'theme', 'layout', 'style', 'ui'),
    scenes: purpose('#603f76', 'Scenes', 'Set the scene', 'visual novel', 'sprite', 'background', 'avatar', 'live2d', 'vrm'),
    characters: purpose('#7c373a', 'Characters', 'Build and manage characters', 'card', 'persona', 'group'),
    audio: purpose('#005f60', 'Audio', 'Hear it, or speak to it', 'voice', 'speech', 'sound', 'music', 'tts', 'stt'),
    images: purpose('#165f38', 'Images', 'Work with pictures', 'picture', 'photo', 'caption', 'vision'),
    guidance: purpose('#704500', 'Guidance', 'Steer what the model writes', 'steer', 'direct', 'objective', 'plot'),
    prompt: purpose('#005879', 'Prompt', 'See and tune the prompt', 'token', 'sampler', 'temperature', 'connection', 'debug'),
    scripting: purpose('#49570d', 'Scripting', 'Automate with scripts', 'script', 'automation', 'button', 'stscript'),
    chats: purpose('#00604d', 'Chats', 'Find and tidy chats', 'message', 'translate', 'history', 'folder'),
    connected: purpose('#464883', 'Connected', 'Reach the web and devices', 'web', 'search', 'internet', 'notification', 'device'),
    games: purpose('#793c1f', 'Games', 'Play games', 'play', 'dice', 'roll'),
    commands: uses('/Commands', 'Adds slash commands', 'stscript'),
    macros: uses('Macros', 'Adds macros'),
    'function-tools': uses('Function tools', 'Gives the model function tools', 'tool calling'),
    'wand-menu': uses('Wand menu', 'Adds an entry to the wand menu'),
    'changes-prompt': uses('Changes prompt', 'Reads or changes what is sent to the model'),
    'own-requests': uses('Own requests', 'Sends its own requests to a model'),
    'world-info': uses('World Info', 'Works with lorebooks', 'lorebook'),
    'interface-only': uses('Interface only', 'Changes what you see, not what the model gets'),
};
