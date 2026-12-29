import fetch from 'node-fetch';

/**
 * The only place that knows the API of Hindsight (https://github.com/hindsightai/hindsight).
 * Written for and tested with version 1.3.3.
 */

/** A request to Hindsight that did not work. `status` is 0 when there was no answer. */
export class HindsightError extends Error {
    /**
     * @param {string} message What went wrong
     * @param {number} [status] HTTP status
     */
    constructor(message, status = 0) {
        super(message);
        this.name = 'HindsightError';
        this.status = status;
    }
}

const REQUEST_TIMEOUT = 15000;
/** Hindsight sorts all memories again for each page. With many of them that takes a while, so a few pages are loaded at once. */
const LIST_PAGE = 1000;
/** The pages overlap, because what is learned or deleted meanwhile moves the others. */
const LIST_OVERLAP = 100;
const LIST_REQUESTS = 4;
const LIST_TIMEOUT = 60000;
const LIST_ATTEMPTS = 3;

/** What the model that extracts memories should know about the text it gets. */
const RETAIN_MISSION = 'The text is an exchange from a chat between a user and one or more characters. It is often fiction or roleplay. '
    + 'Remember what happened, what was said and promised, how people feel about each other, and lasting facts about the people, places and things in it. '
    + 'Always name who said, did or believes something. A claim of a character is a claim, not a truth. Do not add anything that is not in the text. '
    + 'Each fact is read alone later, without the text around it. So write the names of the people, animals, things and places it is about, not "he", "it" or "there", and what an answer like "yes" or "deal" was about. '
    + 'Do not guess whether someone is a he or a she. If the text does not say it, repeat the name. '
    + 'The context tells who and what is meant. It is already remembered, so never write a fact that is only in the context, and do not repeat it. '
    + 'Leave out greetings, goodbyes, small gestures and everyday phrases that say nothing new about anyone. If nothing else is left, return no facts.';
/** Hindsight adds these to a fact. The fact already says what matters of them, and they take up the space in the prompt. */
const FACT_DETAILS = / \| (?:When|Where|Involving): [\s\S]*$/;

/** Keeps a text as it is, without a language model. */
const VERBATIM_STRATEGY = 'verbatim';
/** Longer texts are kept in pieces of this many characters. A long reply as a whole would not fit into the prompt. */
const VERBATIM_CHUNK_SIZE = 1000;

/**
 * @param {{ users: string[], characters: string[] }} people Who speaks
 * @param {string} before What was said right before
 * @returns {string} What the model is told about the text that it learns from
 */
function describeContext({ users, characters }, before) {
    const names = [...users.map(x => `${x} (the user)`), ...characters].join(', ');
    return `Chat between ${names}.${before ? ` This was said right before. It only helps to understand the content:\n<<<\n${before}\n>>>` : ''}`;
}

/**
 * @param {string} text Text of a fact from Hindsight
 * @returns {string} Only the fact
 */
export function getFactText(text) {
    return text.replace(FACT_DETAILS, '');
}

export class HindsightClient {
    /**
     * @param {string} url Address of the Hindsight API
     * @param {string} bank Id of the memory bank
     * @param {string} [apiKey] API key, if the server needs one
     */
    constructor(url, bank, apiKey = '') {
        this.url = url.replace(/\/+$/, '');
        this.bankPath = `/v1/default/banks/${encodeURIComponent(bank)}`;
        this.apiKey = apiKey;
    }

    /**
     * @param {string} method HTTP method
     * @param {string} path Path of the route
     * @param {object} [body] JSON body
     * @param {object} [options]
     * @param {number} [options.timeout] Time limit in milliseconds
     * @param {number[]} [options.accept] Error statuses that are an expected answer. They return null
     * @returns {Promise<any>} Parsed answer
     */
    async request(method, path, body, { timeout = REQUEST_TIMEOUT, accept = [] } = {}) {
        const headers = { 'Content-Type': 'application/json' };
        if (this.apiKey) {
            headers.Authorization = `Bearer ${this.apiKey}`;
        }
        let response;
        let text;
        try {
            response = await fetch(this.url + path, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body),
                // The key must not follow a redirect to another server.
                redirect: 'error',
                signal: AbortSignal.timeout(timeout),
            });
            text = await response.text();
        } catch (error) {
            throw new HindsightError(error.name === 'AbortError' || error.name === 'TimeoutError' ? 'Request to Hindsight timed out' : `Could not connect to Hindsight: ${error.message}`);
        }
        if (accept.includes(response.status)) {
            return null;
        }
        if (!response.ok) {
            throw new HindsightError(`Hindsight returned ${response.status}: ${text.slice(0, 300)}`, response.status);
        }
        try {
            return text ? JSON.parse(text) : {};
        } catch {
            throw new HindsightError('Invalid response. Check the server URL.', response.status);
        }
    }

    /**
     * @returns {Promise<string>} Version of the server. Throws if it can't be used
     */
    async check() {
        const health = await this.request('GET', '/health', undefined, { timeout: 5000 });
        if (health?.status !== 'healthy') {
            throw new HindsightError('Hindsight is not ready');
        }
        const version = await this.request('GET', '/version', undefined, { timeout: 5000 });
        // Also shows whether the key is accepted.
        await this.request('GET', '/v1/default/banks?limit=1', undefined, { timeout: 5000 });
        return String(version?.api_version ?? version?.version ?? '');
    }

    /** Creates the bank, or brings its settings up to date. */
    async prepareBank() {
        await this.request('PUT', this.bankPath, {});
        await this.request('PATCH', `${this.bankPath}/config`, {
            updates: {
                retain_mission: RETAIN_MISSION,
                // An observation that is written while one of its sources is deleted keeps the deleted content.
                // So SillyTavern starts the consolidation itself, and never deletes while one is running.
                enable_auto_consolidation: false,
                // Follows names that memories have in common. In a chat all of them are about the same few people, so it finds everything.
                enable_graph_retrieval: false,
                retain_strategies: { [VERBATIM_STRATEGY]: { retain_extraction_mode: 'chunks', retain_chunk_size: VERBATIM_CHUNK_SIZE } },
            },
        });
    }

    async deleteBank() {
        await this.request('DELETE', this.bankPath, undefined, { accept: [404], timeout: 60000 });
    }

    /**
     * Starts to learn one document. Sending the same operation again does nothing.
     * @param {object} document
     * @param {string} document.id Document id
     * @param {string} document.text Content
     * @param {string} document.date Date of the content. Ignored if it is not an ISO date
     * @param {string} document.tag Scope that it belongs to
     * @param {string} [document.context] What came before. Helps to understand the content, but is not learned
     * @param {{ users: string[], characters: string[] }} [document.people] Who speaks in the content and the context
     * @param {boolean} [document.isVerbatim] Whether to keep the text as it is, instead of extracting what matters
     * @param {string} operationId UUID of the operation
     */
    async retain({ id, text, date, tag, context = '', people, isVerbatim = false }, operationId) {
        const isIsoDate = /^\d{4}-\d{2}-\d{2}T/.test(date) && Number.isFinite(Date.parse(date));
        await this.request('POST', `${this.bankPath}/memories`, {
            async: true,
            operation_id: operationId,
            items: [{
                content: text,
                document_id: id,
                timestamp: isIsoDate ? date : 'unset',
                tags: [tag],
                observation_scopes: [[tag]],
                ...(people && !isVerbatim ? { context: describeContext(people, context) } : {}),
                ...(isVerbatim ? { strategy: VERBATIM_STRATEGY } : {}),
            }],
        });
    }

    /**
     * @param {string} operationId UUID of the operation
     * @returns {Promise<{ status: string, error: string }>} Status, 'not_found' if the server does not know it
     */
    async getOperation(operationId) {
        const operation = await this.request('GET', `${this.bankPath}/operations/${operationId}`, undefined, { accept: [404] });
        return { status: operation?.status ?? 'not_found', error: String(operation?.error_message ?? '') };
    }

    /**
     * Moves a document to another scope, without learning it again. Observations that come from it are made again.
     * @param {string} id Document id
     * @param {string} tag Scope that it belongs to
     */
    async setTag(id, tag) {
        await this.request('PATCH', `${this.bankPath}/documents/${id}`, { tags: [tag], observation_scopes: [[tag]] });
    }

    /**
     * Deletes a document with all facts and observations that come from it.
     * @param {string} id Document id
     */
    async deleteDocument(id) {
        await this.request('DELETE', `${this.bankPath}/documents/${id}`, undefined, { accept: [404] });
    }

    /**
     * @returns {Promise<Map<string, string>>} Ids of all documents in the bank, with their scopes
     */
    async listDocuments() {
        const documents = new Map();
        // In an order that stays the same. If one was missing here, it would count as lost.
        const filter = new URLSearchParams({ limit: String(LIST_PAGE), time_field: 'created_at' });
        for (;;) {
            const page = await this.request('GET', `${this.bankPath}/documents?${filter}`, undefined, { timeout: LIST_TIMEOUT });
            page?.items?.forEach(item => documents.set(item.id, item.tags?.[0] ?? ''));
            if (!page?.next_cursor) {
                return documents;
            }
            filter.set('cursor', page.next_cursor);
        }
    }

    /**
     * @param {string} id Document id
     * @returns {Promise<boolean>} Whether it is in the bank
     */
    async hasDocument(id) {
        return !!await this.request('GET', `${this.bankPath}/documents/${id}`, undefined, { accept: [404] });
    }

    /** Starts to combine new facts into observations. */
    async consolidate() {
        await this.request('POST', `${this.bankPath}/consolidate`, {});
    }

    /**
     * @returns {Promise<boolean>} Whether observations are being written, or are about to be
     */
    async isConsolidating() {
        for (const status of ['processing', 'pending']) {
            const answer = await this.request('GET', `${this.bankPath}/operations?type=consolidation&status=${status}&limit=1`);
            if (answer?.operations?.length) {
                return true;
            }
        }
        return false;
    }

    /**
     * @param {object} [options]
     * @param {string[]} [options.tags] Only facts in these scopes
     * @param {string} [options.documentId] Only facts from this document
     * @returns {Promise<object[]>} Facts from the oldest to the newest, without observations
     */
    async listFacts({ tags = [], documentId = '' } = {}) {
        const filter = new URLSearchParams(tags.map(tag => ['tags', tag]));
        if (tags.length) {
            filter.set('tags_match', 'any_strict');
        }
        if (documentId) {
            filter.set('document_id', documentId);
        }
        const getPage = async offset => {
            const page = await this.request('GET', `${this.bankPath}/memories/list?${filter}&limit=${LIST_PAGE}&offset=${offset}`, undefined, { timeout: LIST_TIMEOUT });
            return { items: page?.items ?? [], total: page?.total ?? 0 };
        };
        for (let attempt = 1; ; attempt++) {
            const step = LIST_PAGE - LIST_OVERLAP;
            const pages = [await getPage(0)];
            const { total } = pages[0];
            let end = total;
            let next = step;
            await Promise.all(Array.from({ length: LIST_REQUESTS }, async () => {
                while (next < end) {
                    const offset = next;
                    next += step;
                    const page = pages[offset / step] = await getPage(offset);
                    end = Math.max(end, page.total);
                }
            }));
            if (pages.every(x => Math.abs(x.total - total) < LIST_OVERLAP) || attempt === LIST_ATTEMPTS) {
                const facts = new Map(pages.flatMap(x => x.items).filter(x => x.document_id).map(x => [x.id, x]));
                // Hindsight lists the newest first.
                return [...facts.values()].reverse();
            }
        }
    }

    /**
     * @param {string} query What to look for
     * @param {string[]} tags Only facts and observations with one of these tags
     * @param {object} options
     * @param {number} options.maxTokens Size of the answer
     * @param {number} options.timeout Time limit in milliseconds
     * @returns {Promise<{ results: object[], sourceFacts: Record<string, object> }>} Facts, the most relevant first, and the facts behind each observation
     */
    async recall(query, tags, { maxTokens, timeout }) {
        const answer = await this.request('POST', `${this.bankPath}/memories/recall`, {
            query,
            tags,
            tags_match: 'any_strict',
            budget: 'low',
            max_tokens: maxTokens,
            include: { entities: null, source_facts: { max_tokens: -1 } },
        }, { timeout });
        return { results: answer?.results ?? [], sourceFacts: answer?.source_facts ?? {} };
    }
}
