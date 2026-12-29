/**
 * A Hindsight server in memory, with the methods of `HindsightClient`. Every line of a document is a fact, and a
 * consolidation puts all facts of a scope into one observation. That is the worst case for deleted memories.
 */
export class FakeHindsight {
    constructor() {
        this.banks = new Map();
        /** Keeps operations from finishing while true */
        this.isLearningHeld = false;
        this.isConsolidationHeld = false;
        this.isDown = false;
        /** Texts that were sent to be learned, in order */
        this.learned = [];
        /** Everything that was sent with them */
        this.documents = [];
        this.calls = [];
    }

    release() {
        this.isLearningHeld = false;
        this.isConsolidationHeld = false;
        for (const bank of this.banks.values()) {
            this.#learn(bank);
            this.#consolidate(bank);
        }
    }

    #learn(bank) {
        for (const [operation, document] of this.isLearningHeld ? [] : bank.operations) {
            if (document) {
                bank.documents.set(document.id, {
                    tag: document.tag,
                    text: document.text,
                    facts: document.text.split('\n').map((text, index) => ({ id: `${document.id}-${index}`, type: 'world', text, document_id: document.id, occurred_start: '2000-01-01T00:00:00Z', mentioned_at: document.date })),
                });
                bank.observations = bank.observations.filter(x => !x.documents.includes(document.id));
                bank.operations.set(operation, null);
            }
        }
    }

    #consolidate(bank) {
        if (!bank.consolidating || this.isConsolidationHeld) {
            return;
        }
        // Like the real one: the text comes from what was there at the start, the sources from what is left at the end.
        bank.observations = [];
        for (const [tag, facts] of bank.consolidating) {
            const left = facts.filter(x => bank.documents.has(x.document_id));
            if (left.length) {
                bank.observations.push({
                    id: `observation-${tag}`, tag, type: 'observation', text: `Summary. ${facts.map(x => x.text).join(' ')}`,
                    source_fact_ids: left.map(x => x.id), documents: left.map(x => x.document_id),
                });
            }
        }
        bank.consolidating = null;
    }

    createClient = (url, bankId) => {
        const getBank = () => {
            if (this.isDown) {
                throw new Error('Hindsight can\'t be reached');
            }
            const bank = this.banks.get(`${url} ${bankId}`) ?? { documents: new Map(), operations: new Map(), observations: [], consolidating: null };
            this.banks.set(`${url} ${bankId}`, bank);
            return bank;
        };
        const call = (name, handler) => async (...args) => {
            this.calls.push(name);
            return handler(getBank(), ...args);
        };
        const removeDocument = (bank, id) => {
            bank.documents.delete(id);
            bank.observations = bank.observations.filter(x => !x.documents.includes(id));
        };
        return {
            check: call('check', () => 'fake'),
            prepareBank: call('prepareBank', () => { }),
            deleteBank: call('deleteBank', () => { this.banks.delete(`${url} ${bankId}`); }),
            retain: call('retain', (bank, document, operation) => {
                // Like the real one, it does not learn the same text again
                if (bank.documents.get(document.id)?.text === document.text) {
                    bank.operations.set(operation, null);
                } else if (!bank.operations.has(operation)) {
                    this.learned.push(document.text);
                    this.documents.push(document);
                    bank.operations.set(operation, document);
                    this.#learn(bank);
                }
            }),
            getOperation: call('getOperation', (bank, operation) =>
                ({ status: !bank.operations.has(operation) ? 'not_found' : bank.operations.get(operation) ? 'pending' : 'completed', error: '' })),
            setTag: call('setTag', (bank, id, tag) => {
                bank.documents.get(id).tag = tag;
                bank.observations = bank.observations.filter(x => !x.documents.includes(id));
            }),
            deleteDocument: call('deleteDocument', removeDocument),
            hasDocument: call('hasDocument', (bank, id) => bank.documents.has(id)),
            listDocuments: call('listDocuments', bank => new Map([...bank.documents].map(([id, { tag }]) => [id, tag]))),
            consolidate: call('consolidate', bank => {
                bank.consolidating = new Map();
                for (const { tag, facts } of bank.documents.values()) {
                    bank.consolidating.set(tag, [...bank.consolidating.get(tag) ?? [], ...facts]);
                }
                this.#consolidate(bank);
            }),
            isConsolidating: call('isConsolidating', bank => !!bank.consolidating),
            listFacts: call('listFacts', (bank, { tags = [], documentId = '' }) => [...bank.documents.values()]
                .filter(x => !tags.length || tags.includes(x.tag)).flatMap(x => x.facts).filter(x => !documentId || x.document_id === documentId)),
            recall: call('recall', (bank, _query, tags) => {
                const facts = [...bank.documents.values()].filter(x => tags.includes(x.tag)).flatMap(x => x.facts);
                return {
                    results: [...bank.observations.filter(x => tags.includes(x.tag)), ...facts],
                    sourceFacts: Object.fromEntries([...bank.documents.values()].flatMap(x => x.facts).map(x => [x.id, x])),
                };
            }),
        };
    };
}
