/** @typedef {import('./tool-questions.js').Question} Question */
/** @typedef {import('./tool-questions.js').QuestionField} QuestionField */

/** Types of the inputs for the formats a server can ask for. */
const INPUT_TYPES = { email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local' };

/**
 * Gets the options of a choice. There are several ways to write them in a schema.
 * @param {any} schema Schema of the field, or of the items of a list
 * @returns {import('./tool-questions.js').QuestionOption[]|null} Options, or null if it is not a choice
 */
function getOptions(schema) {
    const titled = schema?.oneOf ?? schema?.anyOf;
    if (Array.isArray(titled)) {
        return titled.map(option => ({ value: option.const, label: option.title, description: option.description }));
    }
    return Array.isArray(schema?.enum) ? schema.enum.map((value, index) => ({ value, label: schema.enumNames?.[index] })) : null;
}

/**
 * @param {string} name Name of the field
 * @param {any} schema Schema of the field
 * @param {boolean} required Whether the user has to answer it
 * @returns {QuestionField} The field
 */
function createField(name, schema, required) {
    const field = { name, label: schema.title || name, description: schema.description, required, value: schema.default };
    const isList = schema.type === 'array';
    const options = getOptions(isList ? schema.items : schema);
    if (options) {
        return { ...field, type: 'choice', options, multiple: isList, minItems: schema.minItems, maxItems: schema.maxItems };
    }
    const getLimits = names => Object.fromEntries(Object.entries(names).filter(([, value]) => value !== undefined));
    switch (schema.type) {
        case 'boolean':
            return { ...field, type: 'boolean' };
        case 'number':
        case 'integer':
            return { ...field, type: 'number', limits: getLimits({ min: schema.minimum, max: schema.maximum, step: schema.type === 'integer' ? 1 : undefined }) };
        default:
            return { ...field, type: 'text', inputType: INPUT_TYPES[schema.format], limits: getLimits({ minlength: schema.minLength, maxlength: schema.maxLength }) };
    }
}

/**
 * Turns the question of an MCP server into one for the user.
 * @param {string} source Name of the connection
 * @param {{mode?: string, message: string, url?: string, requestedSchema?: {properties?: Record<string, any>, required?: string[]}}} request What the server asks
 * @returns {Question} The question
 */
export function createMcpQuestion(source, { mode, message, url, requestedSchema }) {
    if (mode === 'url') {
        if (!/^https?:\/\//.test(url ?? '')) {
            throw new Error('The server wants to open an address that is not a web page.');
        }
        return { source, message, url };
    }
    const { properties = {}, required = [] } = requestedSchema ?? {};
    return { source, message, fields: Object.entries(properties).map(([name, schema]) => createField(name, schema, required.includes(name))) };
}
