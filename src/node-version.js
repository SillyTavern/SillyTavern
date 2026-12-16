import process from 'node:process';

const MIN_NODE_MAJOR = 24;

// Bun reports a Node version of its own. It is unsupported, but not blocked.
if (!process.versions.bun && Number.parseInt(process.versions.node) < MIN_NODE_MAJOR) {
    console.error(`OniTavern requires Node.js ${MIN_NODE_MAJOR} or newer, but this is ${process.version}. Install a newer version from https://nodejs.org/ and start again.`);
    process.exit(1);
}
