/*
 * The frame that shows the pages of MCP servers (MCP Apps) in the browser. Such a page is written by somebody else, so it
 * must not reach SillyTavern. The headers of the frame make sure of that: it has an origin of its own, without access to
 * cookies, storage or the page around it, and it only loads from the addresses its server declared.
 */

/** Address in a Content Security Policy, for example https://*.example.com */
const SOURCE = /^(?:https?|wss?):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}|\*))?(?:\/[\w\-.~/%]*)?$/i;

const PERMISSIONS = 'allow-scripts allow-forms';

/**
 * Gets the addresses that can be used in a policy. SillyTavern itself is never one of them.
 * @param {any} sources What the server declared
 * @param {{hostname: string, port: string}} own Where SillyTavern runs
 * @returns {string[]} Addresses
 */
function getAllowedSources(sources, own) {
    return (Array.isArray(sources) ? sources : []).filter(source => {
        const [match, wildcard, hostname = '', port = ''] = SOURCE.exec(String(source)) ?? [];
        const [ownName, name] = [own.hostname, hostname].map(x => x.toLowerCase());
        const isOwn = ownName === name || (wildcard && ownName.endsWith(`.${name}`));
        return match && port !== '*' && port !== own.port && !isOwn;
    });
}

/**
 * Creates the Content Security Policy for a page. Everything the server did not declare is blocked.
 * @param {{connectDomains?: string[], resourceDomains?: string[], frameDomains?: string[], baseUriDomains?: string[]}|null} declared What the server declared
 * @param {{hostname: string, port: string}} own Where SillyTavern runs
 * @returns {string} The policy
 */
export function createAppPolicy(declared, own) {
    const getSources = name => getAllowedSources(declared?.[name], own).join(' ');
    const resources = getSources('resourceDomains');
    return Object.entries({
        'sandbox': PERMISSIONS,
        'default-src': '\'none\'',
        // The page cannot do more with eval than with its own scripts, and some libraries need it.
        'script-src': `'unsafe-inline' 'unsafe-eval' blob: data: ${resources}`,
        'worker-src': 'blob: data:',
        'style-src': `'unsafe-inline' blob: data: ${resources}`,
        'img-src': `blob: data: ${resources}`,
        'font-src': `blob: data: ${resources}`,
        'media-src': `blob: data: ${resources}`,
        'connect-src': getSources('connectDomains') || '\'none\'',
        'frame-src': getSources('frameDomains') || '\'none\'',
        'base-uri': getSources('baseUriDomains') || '\'none\'',
        'object-src': '\'none\'',
        'form-action': '\'none\'',
        'frame-ancestors': '\'self\'',
    }).map(([name, value]) => `${name} ${value.trim()}`).join('; ');
}

/**
 * The document of the frame. It gets the page of the server and a port from the browser part of SillyTavern, shows the
 * page in a second frame, which inherits the policy, and passes the messages between the two on. Because of the policy,
 * the page cannot leave for another address either.
 */
export const APP_FRAME = `<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<title>MCP App</title>
<style>
html, body, iframe { display: block; width: 100%; height: 100%; margin: 0; border: 0; }
body { overflow: hidden; }
</style>
<body>
<script>
addEventListener('message', ({ source, data, ports: [port] }) => {
    if (source !== parent || !port) return;
    const page = document.createElement('iframe');
    page.sandbox = '${PERMISSIONS}';
    page.title = document.title;
    page.style.colorScheme = document.documentElement.style.colorScheme = data.colorScheme;
    page.srcdoc = data.html;
    addEventListener('message', event => event.source === page.contentWindow && port.postMessage(event.data));
    port.onmessage = event => page.contentWindow.postMessage(event.data, '*');
    document.body.append(page);
}, { once: true });
</script>
</body>
</html>`;
