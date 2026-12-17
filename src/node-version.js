import process from 'node:process';

const MIN_NODE_VERSION = [24, 15];

const [major, minor] = process.versions.node.split('.').map(Number);
const tooOld = major < MIN_NODE_VERSION[0] || (major === MIN_NODE_VERSION[0] && minor < MIN_NODE_VERSION[1]);

// Bun reports a Node version of its own. It is unsupported, but not blocked.
if (!process.versions.bun && tooOld) {
    console.error(`OniTavern requires Node.js ${MIN_NODE_VERSION.join('.')} or newer, but this is ${process.version}. Install a newer version from https://nodejs.org/ and start again.`);
    process.exit(1);
}
