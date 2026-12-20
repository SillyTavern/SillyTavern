import { createServerFetch } from './requests.js';

const ICON_SIZE_LIMIT = 512 * 1024;
const ICON_TIMEOUT = 10 * 1000;
const MAX_ICONS = 3;
const IMAGE_TYPE = /^image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/;

/**
 * Whether an address belongs to the website of a server, for example "example.com" for "mcp.example.com".
 * @param {URL} address Address of an icon
 * @param {URL} server Address of the server
 * @returns {boolean} Whether it does
 */
function isSameWebsite(address, server) {
    if (address.origin === server.origin) {
        return true;
    }
    const isInside = (host, parent) => parent.includes('.') && host.endsWith(`.${parent}`);
    const { hostname } = address;
    return address.protocol === 'https:' && (hostname === server.hostname || isInside(hostname, server.hostname) || isInside(server.hostname, hostname));
}

/**
 * Gets where the icon of a server can be, the best place first.
 * @param {{src: string, theme?: string}[]} icons Icons the server names
 * @param {string} url Address of the server, empty for a local program
 * @returns {string[]} Addresses
 */
export function getIconAddresses(icons, url) {
    const server = url ? new URL(url) : null;
    const named = icons
        .filter(({ src }) => typeof src === 'string' && (src.startsWith('data:') || (server && URL.canParse(src) && isSameWebsite(new URL(src), server))))
        // The default theme is dark
        .sort((a, b) => Number(a.theme === 'light') - Number(b.theme === 'light'))
        .slice(0, MAX_ICONS)
        .map(({ src }) => src);
    if (!server) {
        return named;
    }
    const website = new URL('/favicon.ico', server);
    website.hostname = website.hostname.replace(/^mcp\.(?=.+\.)/, '');
    return [...new Set([...named, new URL('/favicon.ico', server).href, website.href])];
}

/**
 * @param {string} address Address of an image
 * @param {string} url Address of the server, empty for a local program
 * @returns {Promise<string>} The image as a data address, empty if it is none
 */
async function loadImage(address, url) {
    if (address.startsWith('data:')) {
        const [, type] = /^data:([^;,]+)[;,]/.exec(address) ?? [];
        return IMAGE_TYPE.test(type) && address.length <= ICON_SIZE_LIMIT ? address : '';
    }
    const response = await createServerFetch(url, ICON_SIZE_LIMIT)(address, { signal: AbortSignal.timeout(ICON_TIMEOUT) });
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !IMAGE_TYPE.test(type)) {
        await response.body?.cancel();
        return '';
    }
    return `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
}

/**
 * Loads the icon of a server: one that it names, or the one of its website. The login of the user is not sent.
 * @param {{src: string, theme?: string}[]} icons Icons the server names
 * @param {string} url Address of the server, empty for a local program
 * @returns {Promise<string>} The icon as a data address, empty if there is none
 */
export async function loadServerIcon(icons, url) {
    for (const address of getIconAddresses(icons, url)) {
        const image = await loadImage(address, url).catch(() => '');
        if (image) {
            return image;
        }
    }
    return '';
}
