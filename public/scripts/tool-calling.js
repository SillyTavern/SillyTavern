import { DOMPurify } from '../lib.js';

import { addOneMessage, chat, event_types, eventSource, getGeneratingApi, getGeneratingModel, main_api, saveChatConditional, system_avatar, systemUserName } from '../script.js';
import { isExternalMediaAllowed, isExternalUrl } from './chats.js';
import { chat_completion_sources, custom_prompt_post_processing_types, getChatCompletionModel, getModelList, oai_settings } from './openai.js';
import { Popup } from './popup.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { SlashCommandClosure } from './slash-commands/SlashCommandClosure.js';
import { enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { enumTypes, SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { slashCommandReturnHelper } from './slash-commands/SlashCommandReturnHelper.js';
import { getCallingExtension, isTrueBoolean } from './utils.js';
import { t } from './i18n.js';
import { getToolAccess, isAllowedToRun, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { isToolFound } from './tool-lookup.js';
import { askForAnswer, askUser, getAnsweredQuestion } from './tool-questions.js';

/** What the model is told about a call when the user stopped the reply */
const STOP_NOTE = {
    NOT_RUN: 'The user stopped the reply, so this tool was not run.',
    RUNNING: 'The user stopped this tool before it was done. It may still have taken effect.',
};

/**
 * @typedef {object} ToolInvocation
 * @property {string} id - A unique identifier for the tool invocation.
 * @property {string} displayName - The display name of the tool.
 * @property {string} name - The name of the tool.
 * @property {string} parameters - The parameters for the tool invocation.
 * @property {string} result - The result of the tool invocation.
 * @property {string?} signature - The thought signature associated with the tool invocation.
 * @property {string?} reasoning - The plaintext reasoning associated with this tool call turn.
 * @property {boolean} [error] - Whether the tool invocation failed.
 * @property {boolean} [stopped] - Whether the reply ended before the tool was done.
 * @property {import('./utils.js').ExtensionSource} [extension] - The extension that the tool was from.
 * @property {string} [connection] - Name of the connection that the tool was from.
 * @property {ToolResultBlock[]} [blocks] - What the user sees of the result. The model only gets the result itself.
 * @property {import('./mcp-files.js').LinkedFile[]} [links] - Files that the result links to, which the model can read.
 * @property {import('./tool-questions.js').AnsweredQuestion[]} [questions] - What the tool asked the user. Only for display.
 */

/**
 * Something a tool shows to the user. HTML is sanitized like the HTML of a message.
 * @typedef {{ type: 'html', html: string } | { type: 'image' | 'audio', url: string, title?: string } | { type: 'file', url: string, name: string, size: number } | import('./mcp-apps.js').AppBlock} ToolResultBlock
 */

/**
 * What a tool gets to know about its call.
 * @typedef {object} ToolCallContext
 * @property {AbortSignal} signal - Aborts when the user stops the reply. Use it to cancel requests.
 * @property {string?} toolCallId - ID of the call. Null if the model did not make it, like with /tools-invoke.
 * @property {(question: Parameters<typeof askForAnswer>[0]) => ReturnType<typeof askForAnswer>} ask - Asks the user a question with options, a text field or both, and waits for the answer. Null if the user skipped it.
 * @property {(question: import('./tool-questions.js').Question) => Promise<import('./tool-questions.js').QuestionAnswer>} askForm - Asks the user for several things at once, or to open a page.
 */

/**
 * A tool call that is still running. Only used for display, see createInterruptedMessage() for what is saved.
 * @typedef {ToolInvocation & { pending: true, message: string }} PendingToolInvocation
 */

/**
 * Gets the result of a tool call for the prompt. An app the user worked with adds what it told about its current state.
 * @param {ToolInvocation} invocation Tool call
 * @returns {string} Text for the model
 */
export function getToolResultForPrompt({ result, blocks = [] }) {
    const states = blocks.filter(block => block.type === 'app' && block.context).map(block => `[What the user sees on the page of this tool now:]\n${/** @type {import('./mcp-apps.js').AppBlock} */ (block).context}`);
    return [result || '[No content]', ...states].join('\n\n');
}

/**
 * Gets the images that a tool returned, for models that can see them. Like in the chat, images of other websites are left out if the user blocks them.
 * @param {ToolInvocation} invocation Tool call
 * @returns {string[]} Addresses of the images
 */
export function getToolResultImages({ blocks = [] }) {
    const isAllowed = url => url && (isExternalMediaAllowed() || !isExternalUrl(url));
    return blocks.filter(block => block.type === 'image').map(block => /** @type {{url: string}} */ (block).url).filter(isAllowed);
}

/**
 * A tool result that shows more to the user than text. A tool that returns anything else still works as before.
 */
export class ToolResult {
    /**
     * @param {any} result What the model gets. Anything but a string is turned into JSON.
     * @param {object} [options] Options
     * @param {ToolResultBlock[]} [options.blocks] What the user sees below the line of the call
     * @param {boolean} [options.isError] Whether the tool failed. The model still gets the result.
     * @param {import('./mcp-files.js').LinkedFile[]} [options.links] Files that the result links to, which the model can read
     */
    constructor(result, { blocks = [], isError = false, links = [] } = {}) {
        this.text = typeof result === 'string' ? result : JSON.stringify(result);
        this.blocks = blocks;
        this.isError = isError;
        this.links = links;
    }
}

/**
 * @typedef {object} ToolInvocationResult
 * @property {ToolInvocation[]} invocations Tool invocations (both successful and failed)
 * @property {Error[]} errors Errors that occurred during tool invocation
 * @property {string[]} stealthCalls Names of stealth tools that were invoked
 */

/**
 * @typedef {object} ToolRegistration
 * @property {string} name - The name of the tool.
 * @property {string} displayName - The display name of the tool.
 * @property {string} description - A description of the tool.
 * @property {object} parameters - The parameters for the tool.
 * @property {(parameters: any, context: ToolCallContext) => any} action - The action to perform when the tool is invoked. Return a ToolResult to show more than text.
 * @property {function} [formatMessage] - A function to format the tool call message.
 * @property {function} [shouldRegister] - A function to determine if the tool should be registered.
 * @property {boolean} [stealth] - A tool call result will not be shown in the chat. No follow-up generation will be performed.
 * @property {ToolConnection} [connection] - The MCP connection that offers the tool. Extensions do not set this.
 */

/**
 * @typedef {object} ToolConnection
 * @property {string} id - Id of the connection.
 * @property {string} name - Name of the connection.
 * @property {string} tool - Name of the tool on the server.
 * @property {string} target - Identifies the server that the connection leads to.
 */

/**
 * @typedef {object} ToolDefinitionOpenAI
 * @property {string} type - The type of the tool.
 * @property {object} function - The function definition.
 * @property {string} function.name - The name of the function.
 * @property {string} function.description - The description of the function.
 * @property {object} function.parameters - The parameters of the function.
 * @property {function} toString - A function to convert the tool to a string.
 */

/**
 * Assigns nested variables to a scope.
 * @param {import('./slash-commands/SlashCommandScope.js').SlashCommandScope} scope The scope to assign variables to.
 * @param {object} arg Object to assign variables from.
 * @param {string} prefix Prefix for the variable names.
 */
function assignNestedVariables(scope, arg, prefix) {
    Object.entries(arg).forEach(([key, value]) => {
        const newPrefix = `${prefix}.${key}`;
        if (typeof value === 'object' && value !== null) {
            if (Array.isArray(value)) {
                scope.letVariable(newPrefix, JSON.stringify(value));
            }
            assignNestedVariables(scope, value, newPrefix);
        } else {
            scope.letVariable(newPrefix, value);
        }
    });
}

/**
 * Checks if a string is a valid JSON string.
 * @param {string} str The string to check
 * @returns {boolean} If the string is a valid JSON string
 */
function isJson(str) {
    try {
        JSON.parse(str);
        return true;
    } catch {
        return false;
    }
}

/**
 * Tries to parse a string as JSON, returning the original string if parsing fails.
 * @param {string} str The string to try to parse
 * @returns {object|string} Parsed JSON or the original string
 */
function tryParse(str) {
    try {
        return JSON.parse(str);
    } catch {
        return str;
    }
}

/**
 * Stringifies an object if it is not already a string.
 * @param {any} obj The object to stringify
 * @returns {string} A JSON string representation of the object.
 */
function stringify(obj) {
    return typeof obj === 'string' ? obj : JSON.stringify(obj);
}

/**
 * A class that represents a tool definition.
 */
class ToolDefinition {
    /**
     * A unique name for the tool.
     * @type {string}
     */
    #name;

    /**
     * A user-friendly display name for the tool.
     * @type {string}
     */
    #displayName;

    /**
     * A description of what the tool does.
     * @type {string}
     */
    #description;

    /**
     * A JSON schema for the parameters that the tool accepts.
     * @type {object}
     */
    #parameters;

    /**
     * A function that will be called when the tool is executed.
     * @type {function}
     */
    #action;

    /**
     * A function that will be called to format the tool call toast.
     * @type {function}
     */
    #formatMessage;

    /**
     * A function that will be called to determine if the tool should be registered.
     * @type {function}
     */
    #shouldRegister;

    /**
     * A tool call result will not be shown in the chat. No follow-up generation will be performed.
     * @type {boolean}
     */
    #stealth;

    /**
     * The extension that registered the tool. Null if no extension did.
     * @type {import('./utils.js').ExtensionSource?}
     */
    #extension;

    /**
     * The MCP connection that offers the tool. Null for all other tools.
     * @type {ToolConnection?}
     */
    #connection;

    /**
     * Creates a new ToolDefinition.
     * @param {string} name A unique name for the tool.
     * @param {string} displayName A user-friendly display name for the tool.
     * @param {string} description A description of what the tool does.
     * @param {object} parameters A JSON schema for the parameters that the tool accepts.
     * @param {function} action A function that will be called when the tool is executed.
     * @param {function} formatMessage A function that will be called to format the tool call toast.
     * @param {function} shouldRegister A function that will be called to determine if the tool should be registered.
     * @param {boolean} stealth A tool call result will not be shown in the chat. No follow-up generation will be performed.
     * @param {import('./utils.js').ExtensionSource?} extension The extension that registered the tool. Null if no extension did.
     * @param {ToolConnection?} connection The MCP connection that offers the tool. Null for all other tools.
     */
    constructor(name, displayName, description, parameters, action, formatMessage, shouldRegister, stealth, extension = null, connection = null) {
        this.#name = name;
        this.#displayName = displayName;
        this.#description = description;
        this.#parameters = parameters;
        this.#action = action;
        this.#formatMessage = formatMessage;
        this.#shouldRegister = shouldRegister;
        this.#stealth = stealth;
        this.#extension = extension;
        this.#connection = connection;
    }

    /**
     * Converts the ToolDefinition to an OpenAI API representation
     * @returns {ToolDefinitionOpenAI} OpenAI API representation of the tool.
     */
    toFunctionOpenAI() {
        return {
            type: 'function',
            function: {
                name: this.#name,
                description: this.#description,
                parameters: this.#parameters,
            },
            toString: function () {
                return `<div><b>${this.function.name}</b></div><div><small>${this.function.description}</small></div><pre class="justifyLeft wordBreakAll"><code class="flex padding5">${JSON.stringify(this.function.parameters, null, 2)}</code></pre><hr>`;
            },
        };
    }

    /**
     * Invokes the tool with the given parameters.
     * @param {object} parameters The parameters to pass to the tool.
     * @param {ToolCallContext} context What the tool gets to know about the call.
     * @returns {Promise<any>} The result of the tool's action function.
     */
    async invoke(parameters, context) {
        return await this.#action(parameters, context);
    }

    /**
     * Formats a message with the tool invocation.
     * @param {object} parameters The parameters to pass to the tool.
     * @returns {Promise<string>} The formatted message.
     */
    async formatMessage(parameters) {
        return typeof this.#formatMessage === 'function'
            ? await this.#formatMessage(parameters)
            : `Invoking tool: ${this.#displayName || this.#name}`;
    }

    async shouldRegister() {
        return typeof this.#shouldRegister === 'function'
            ? await this.#shouldRegister()
            : true;
    }

    get name() {
        return this.#name;
    }

    get displayName() {
        return this.#displayName;
    }

    get description() {
        return this.#description;
    }

    get connection() {
        return this.#connection;
    }

    /**
     * What the user set for this tool.
     * @returns {import('./tool-access.js').ToolAccess} Access
     */
    get access() {
        return getToolAccess(this.#name, this.#connection);
    }

    /**
     * Whether the model gets this tool with the current settings.
     * @returns {Promise<boolean>} Whether the tool is offered
     */
    async isOffered() {
        const { state, rule } = this.access;
        const isActive = state === TOOL_STATE.ALWAYS || (state === TOOL_STATE.DEMAND && isToolFound(this.#name));
        return isActive && rule !== TOOL_RULE.BLOCKED && await this.shouldRegister();
    }

    get stealth() {
        return this.#stealth;
    }

    get extension() {
        return this.#extension;
    }
}

/**
 * A class that manages the registration and invocation of tools.
 */
export class ToolManager {
    /**
     * A map of tool names to tool definitions.
     * @type {Map<string, ToolDefinition>}
     */
    static #tools = new Map();

    static #INPUT_DELTA_KEY = '__input_json_delta';

    /**
     * The maximum number of times to recurse when parsing tool calls.
     * @type {number}
     */
    static RECURSE_LIMIT = 5;

    /**
     * Returns an Array of all tools that have been registered.
     * @type {ToolDefinition[]}
     */
    static get tools() {
        return Array.from(this.#tools.values());
    }

    /**
     * Registers a new tool with the tool registry.
     * @param {ToolRegistration} tool The tool to register.
     */
    static registerFunctionTool({ name, displayName, description, parameters, action, formatMessage, shouldRegister, stealth, connection }) {
        // Convert WIP arguments
        if (typeof arguments[0] !== 'object') {
            [name, description, parameters, action] = arguments;
        }

        if (this.#tools.has(name)) {
            console.warn(`[ToolManager] A tool with the name "${name}" has already been registered. The definition will be overwritten.`);
        }

        const definition = new ToolDefinition(
            name,
            displayName,
            description,
            parameters,
            action,
            formatMessage,
            shouldRegister,
            stealth,
            getCallingExtension(),
            connection,
        );
        this.#tools.set(name, definition);
        console.log('[ToolManager] Registered function tool:', definition);
    }

    /**
     * Removes a tool from the tool registry.
     * @param {string} name The name of the tool to unregister.
     */
    static unregisterFunctionTool(name) {
        if (!this.#tools.has(name)) {
            return;
        }

        this.#tools.delete(name);
        console.log(`[ToolManager] Unregistered function tool: ${name}`);
    }

    /**
    * Parse tool call parameters -- they're usually JSON, but they can also be empty strings (which are not valid JSON apparently).
    * @param {object} parameters The parameters for a tool call, usually a string with JSON inside
    * @returns {object} The parsed parameters
    */
    static #parseParameters(parameters) {
        return parameters === ''
            ? {}
            : typeof parameters === 'string'
                ? JSON.parse(parameters)
                : parameters;
    }

    /**
     * Invokes a tool by name. Returns the result of the tool's action function.
     * @param {string} name The name of the tool to invoke.
     * @param {object} parameters Function parameters. For example, if the tool requires a "name" parameter, you would pass {name: "value"}.
     * @returns {Promise<string|Error>} The result of the tool's action function. If an error occurs, null is returned. Non-string results are JSON-stringified.
     */
    static async invokeFunctionTool(name, parameters) {
        const result = await this.#runTool(name, parameters, { signal: new AbortController().signal, toolCallId: null });
        if (result instanceof Error) {
            return result;
        }
        return result.isError ? new Error(result.text, { cause: name }) : result.text;
    }

    /**
     * Runs a tool until it is done or the user stops it.
     * @param {string} name The name of the tool
     * @param {object} parameters Function parameters
     * @param {Pick<ToolCallContext, 'signal'|'toolCallId'>} context What the tool gets to know about the call
     * @param {(question: import('./tool-questions.js').AnsweredQuestion) => void} [onAnswered] Called after the user answered a question of the tool
     * @returns {Promise<ToolResult|Error>} The result, or an error if the tool threw one or was stopped
     */
    static async #runTool(name, parameters, context, onAnswered = () => { }) {
        const waiting = new AbortController();
        // False while the user is still asked if the tool may run
        let isStarted = false;
        const stopped = new Promise((_, reject) => {
            context.signal.addEventListener('abort', () => reject(new Error(isStarted ? STOP_NOTE.RUNNING : STOP_NOTE.NOT_RUN)), { once: true, signal: waiting.signal });
        });

        try {
            context.signal.throwIfAborted();
            if (!this.#tools.has(name)) {
                throw new Error(`No tool with the name "${name}" has been registered.`);
            }

            const invokeParameters = this.#parseParameters(parameters);
            const tool = this.#tools.get(name);
            const run = async () => {
                const details = { title: tool.displayName || name, source: tool.connection?.name, parameters: invokeParameters };
                const askForm = async question => {
                    const answer = await askUser(question, context.signal);
                    onAnswered(getAnsweredQuestion(question, answer));
                    return answer;
                };
                const ask = question => askForAnswer(question, tool.displayName || name, askForm);
                if (!await isAllowedToRun(tool.access, details, context.signal)) {
                    return new ToolResult('The user did not allow this tool to run. It was not run.', { isError: true });
                }
                isStarted = true;
                return await tool.invoke(invokeParameters, { ...context, ask, askForm });
            };
            const result = await Promise.race([run(), stopped]);
            return result instanceof ToolResult ? result : new ToolResult(result);
        } catch (error) {
            console.error(`[ToolManager] An error occurred while invoking the tool "${name}":`, error);

            if (error instanceof Error) {
                error.cause = name;
                return error;
            }

            return new Error('Unknown error occurred while invoking the tool.', { cause: name });
        } finally {
            waiting.abort();
        }
    }

    /**
     * Gets what a tool call depends on: the server it goes to, and what the model knows about the parameters.
     * Tools of extensions have no such thing. If two have the same name, the last one counts.
     * @param {ToolDefinition} tool The tool
     * @returns {string} Text that changes when a call for the old tool must not go to the new one
     */
    static #getIdentity(tool) {
        const { id, target, tool: name } = tool.connection ?? {};
        return id ? JSON.stringify([id, target, name, tool.toFunctionOpenAI().function.parameters]) : '';
    }

    /**
     * Checks whether a call still belongs to the tool that the model knew when it wrote the call.
     * What it wrote for one server must not go to another one.
     * @param {string} name The name of the tool
     * @param {ReadonlyMap<string, string>?} offeredTools What the model was offered, null if that is not known
     * @returns {string} Why the call must not run, for the model. Empty if it may.
     */
    static #getProblem(name, offeredTools) {
        const tool = this.#tools.get(name);
        if (!tool || !offeredTools) {
            return '';
        }
        if (!offeredTools.has(name)) {
            const isRestricted = tool.connection || tool.access.state === TOOL_STATE.DEMAND;
            return isRestricted ? 'You did not have this tool when you wrote this call, so it was not run. You can use it once you have it.' : '';
        }
        return offeredTools.get(name) === this.#getIdentity(tool) ? '' : 'This tool was changed or replaced in the meantime, so this call was not run.';
    }

    /**
     * Checks if a tool is a stealth tool.
     * @param {string} name The name of the tool to check.
     * @returns {boolean} Whether the tool is a stealth tool.
     */
    static isStealthTool(name) {
        if (!this.#tools.has(name)) {
            return false;
        }

        const tool = this.#tools.get(name);
        return !!tool.stealth;
    }

    /**
     * Gets the extension that registered a tool.
     * @param {string} name The name of the tool.
     * @returns {import('./utils.js').ExtensionSource?} The extension, or null if the tool is unknown or no extension registered it.
     */
    static getToolExtension(name) {
        return this.#tools.get(name)?.extension ?? null;
    }

    /**
     * Formats a message for a tool call by name.
     * @param {string} name The name of the tool to format the message for.
     * @param {object} parameters Function tool call parameters.
     * @returns {Promise<string>} The formatted message for the tool call.
     */
    static async formatToolCallMessage(name, parameters) {
        if (!this.#tools.has(name)) {
            return `Invoked unknown tool: ${name}`;
        }

        try {
            const tool = this.#tools.get(name);
            const formatParameters = this.#parseParameters(parameters);
            return await tool.formatMessage(formatParameters);
        } catch (error) {
            console.error(`[ToolManager] An error occurred while formatting the tool call message for "${name}":`, error);
            return `Invoking tool: ${name}`;
        }
    }

    /**
     * Gets the display name of a tool by name.
     * @param {string} name
     * @returns {string} The display name of the tool.
     */
    static getDisplayName(name) {
        if (!this.#tools.has(name)) {
            return name;
        }

        const tool = this.#tools.get(name);
        return tool.displayName || name;
    }

    /**
     * Register function tools for the next chat completion request.
     * @param {object} data Generation data
     * @returns {Promise<ReadonlyMap<string, string>>} What was registered, by the names of the tools. See getSentTools().
     */
    static async registerFunctionToolsOpenAI(data) {
        const tools = [];
        const offeredTools = new Map();

        for (const tool of ToolManager.tools) {
            const register = await tool.isOffered();
            if (!register) {
                console.log('[ToolManager] Skipping tool registration:', tool);
                continue;
            }
            tools.push(tool.toFunctionOpenAI());
            offeredTools.set(tool.name, this.#getIdentity(tool));
        }
        if (tools.length) {
            console.log('[ToolManager] Registered function tools:', tools);

            data.tools = tools;
            data.tool_choice = 'auto';
        }
        return offeredTools;
    }

    /**
     * Gets which tools a request offers to the model, after extensions could change it. The calls of its reply belong to these tools.
     * @param {{tools?: any[]}} data Generation data as it is sent
     * @param {ReadonlyMap<string, string>} registered What registerFunctionToolsOpenAI() registered for it
     * @returns {ReadonlyMap<string, string>} What the tools were, by their names. Those that something else added have no identity.
     */
    static getSentTools({ tools }, registered) {
        const names = Array.isArray(tools) ? tools.map(tool => tool?.function?.name).filter(Boolean) : [];
        return new Map(names.map(name => [name, registered.get(name) ?? '']));
    }

    /**
     * Utility function to parse tool calls from a parsed response.
     * @param {any[]} toolCalls The tool calls to update.
     * @param {any} parsed The parsed response from the OpenAI API.
     * @param {object} toolSignatures Optional mapping of tool call IDs to thought signatures.
     * @param {ChatCompletionSettings} [settings] Settings of the request, defaults to the selected ones
     * @returns {void}
     */
    static parseToolCalls(toolCalls, parsed, toolSignatures = {}, settings = oai_settings) {
        if (!this.isToolCallingSupported(settings)) {
            return;
        }
        if (Array.isArray(parsed?.choices)) {
            for (const choice of parsed.choices) {
                const choiceIndex = (typeof choice.index === 'number') ? choice.index : null;
                const choiceDelta = choice.delta;

                if (choiceIndex === null || !choiceDelta) {
                    continue;
                }

                const toolCallDeltas = choiceDelta?.tool_calls;

                if (!Array.isArray(toolCallDeltas)) {
                    continue;
                }

                if (!Array.isArray(toolCalls[choiceIndex])) {
                    toolCalls[choiceIndex] = [];
                }

                for (const toolCallDelta of toolCallDeltas) {
                    const toolCallIndex = toolCallDelta?.index >= 0 ? toolCallDelta.index : toolCallDeltas.indexOf(toolCallDelta);

                    if (isNaN(toolCallIndex)) {
                        continue;
                    }

                    if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                        toolCalls[choiceIndex][toolCallIndex] = {};
                    }

                    const targetToolCall = toolCalls[choiceIndex][toolCallIndex];

                    ToolManager.#applyToolCallDelta(targetToolCall, toolCallDelta);

                    // Transfer thought signature if available
                    if (Object.hasOwn(toolSignatures, targetToolCall.id)) {
                        targetToolCall.signature = toolSignatures[targetToolCall.id];
                    }
                }
            }
        }
        const cohereToolEvents = ['message-start', 'tool-call-start', 'tool-call-delta', 'tool-call-end'];
        if (cohereToolEvents.includes(parsed?.type) && typeof parsed?.delta?.message === 'object') {
            const choiceIndex = 0;
            const toolCallIndex = parsed?.index ?? 0;

            if (!Array.isArray(toolCalls[choiceIndex])) {
                toolCalls[choiceIndex] = [];
            }

            if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                toolCalls[choiceIndex][toolCallIndex] = {};
            }

            const targetToolCall = toolCalls[choiceIndex][toolCallIndex];
            ToolManager.#applyToolCallDelta(targetToolCall, parsed.delta.message);
        }
        if (typeof parsed?.content_block === 'object') {
            const choiceIndex = 0;
            const toolCallIndex = parsed?.index ?? 0;

            if (parsed?.content_block?.type === 'tool_use') {
                if (!Array.isArray(toolCalls[choiceIndex])) {
                    toolCalls[choiceIndex] = [];
                }
                if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                    toolCalls[choiceIndex][toolCallIndex] = {};
                }
                const targetToolCall = toolCalls[choiceIndex][toolCallIndex];
                ToolManager.#applyToolCallDelta(targetToolCall, parsed.content_block);
            }
        }
        if (typeof parsed?.delta === 'object') {
            const choiceIndex = 0;
            const toolCallIndex = parsed?.index ?? 0;
            const targetToolCall = toolCalls[choiceIndex]?.[toolCallIndex];
            if (targetToolCall) {
                if (parsed?.delta?.type === 'input_json_delta') {
                    const jsonDelta = parsed?.delta?.partial_json;
                    if (!targetToolCall[this.#INPUT_DELTA_KEY]) {
                        targetToolCall[this.#INPUT_DELTA_KEY] = '';
                    }
                    targetToolCall[this.#INPUT_DELTA_KEY] += jsonDelta;
                }
            }
        }
        if (parsed?.type === 'content_block_stop') {
            const choiceIndex = 0;
            const toolCallIndex = parsed?.index ?? 0;
            const targetToolCall = toolCalls[choiceIndex]?.[toolCallIndex];
            if (targetToolCall) {
                const jsonDeltaString = targetToolCall[this.#INPUT_DELTA_KEY];
                if (jsonDeltaString) {
                    try {
                        const jsonDelta = { input: JSON.parse(jsonDeltaString) };
                        delete targetToolCall[this.#INPUT_DELTA_KEY];
                        ToolManager.#applyToolCallDelta(targetToolCall, jsonDelta);
                    } catch (error) {
                        console.warn('[ToolManager] Failed to apply input JSON delta:', error);
                    }
                }
            }
        }
        if (Array.isArray(parsed?.candidates)) {
            for (let choiceIndex = 0; choiceIndex < parsed.candidates.length; choiceIndex++) {
                const candidate = parsed.candidates[choiceIndex];
                if (Array.isArray(candidate?.content?.parts)) {
                    for (let partIndex = 0; partIndex < candidate.content.parts.length; partIndex++) {
                        const part = candidate.content.parts[partIndex];
                        if (part.functionCall) {
                            if (!Array.isArray(toolCalls[choiceIndex])) {
                                toolCalls[choiceIndex] = [];
                            }
                            const toolCallIndex = toolCalls[choiceIndex].length;
                            if (toolCalls[choiceIndex][toolCallIndex] === undefined) {
                                toolCalls[choiceIndex][toolCallIndex] = {};
                            }
                            const targetToolCall = toolCalls[choiceIndex][toolCallIndex];
                            if (part.thoughtSignature) {
                                targetToolCall.thoughtSignature = part.thoughtSignature;
                            }
                            ToolManager.#applyToolCallDelta(targetToolCall, part.functionCall);
                        }
                    }
                }
            }
        }
    }

    /**
     * Apply a tool call delta to a target object.
     * @param {object} target The target object to apply the delta to
     * @param {object} delta The delta object to apply
     */
    static #applyToolCallDelta(target, delta) {
        for (const key in delta) {
            if (!Object.prototype.hasOwnProperty.call(delta, key)) continue;
            if (key === '__proto__' || key === 'constructor') continue;

            const deltaValue = delta[key];
            const targetValue = target[key];

            if (deltaValue === null || deltaValue === undefined) {
                // Don't reset the value if it already exists
                if (targetValue) {
                    continue;
                }
                target[key] = deltaValue;
                continue;
            }

            if (typeof deltaValue === 'string') {
                // `id`, `name`, `type` are sent in full by some providers on every
                // streaming chunk; concatenating them would duplicate the value.
                if (key === 'id' || key === 'name' || key === 'type') {
                    if (!targetValue) {
                        target[key] = deltaValue;
                    }
                } else if (typeof targetValue === 'string') {
                    // Concatenate strings
                    target[key] = targetValue + deltaValue;
                } else {
                    target[key] = deltaValue;
                }
            } else if (typeof deltaValue === 'object' && !Array.isArray(deltaValue)) {
                if (typeof targetValue !== 'object' || targetValue === null || Array.isArray(targetValue)) {
                    target[key] = {};
                }
                // Recursively apply deltas to nested objects
                ToolManager.#applyToolCallDelta(target[key], deltaValue);
            } else {
                // Assign other types directly
                target[key] = deltaValue;
            }
        }
    }

    /**
     * Checks if tool calling is supported for the current settings and generation type.
     * @param {ChatCompletionSettings} settings Optional chat completion settings
     * @param {string} model Optional model name
     * @returns {boolean} Whether tool calling is supported for the given type
     */
    static isToolCallingSupported(settings = null, model = null) {
        settings = settings ?? oai_settings;
        model = model ?? getChatCompletionModel(settings);

        if ((settings === oai_settings && main_api !== 'openai') || !settings.function_calling) {
            return false;
        }

        // GPT-6 Astra requires Responses for tools. Sol and Luna allow Chat Completions tools only without reasoning.
        if ([chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(settings.chat_completion_source)
            && (/^gpt-(?:6-astra|6\.1-(?:sol|terra))/.test(model) || (/^gpt-6-(sol|luna)/.test(model) && settings.reasoning_effort !== 'min'))) {
            return false;
        }

        // Post-processing will forcefully remove past tool calls from the prompt, making them useless
        const { NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS } = custom_prompt_post_processing_types;
        const allowedPromptPostProcessing = [NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS];
        if (!allowedPromptPostProcessing.includes(settings.custom_prompt_post_processing)) {
            return false;
        }

        const currentModel = getModelList(settings).find(m => m.id === model);
        if (currentModel) {
            switch (settings.chat_completion_source) {
                case chat_completion_sources.POLLINATIONS:
                    return currentModel.tools;
                case chat_completion_sources.FIREWORKS:
                    return currentModel.supports_tools;
                case chat_completion_sources.OPENROUTER:
                    return currentModel.supported_parameters?.includes('tools');
                case chat_completion_sources.MISTRALAI:
                    return currentModel.capabilities?.function_calling;
                case chat_completion_sources.AIMLAPI:
                    return currentModel.features?.includes('openai/chat-completion.function');
                case chat_completion_sources.CHUTES:
                    return currentModel.supported_features?.includes('tools');
                case chat_completion_sources.ELECTRONHUB:
                    return currentModel.metadata?.function_call;
                case chat_completion_sources.WORKERS_AI:
                    return Array.isArray(currentModel.properties) && currentModel.properties.some(p => p.property_id === 'function_calling' && p.value === 'true');
            }
        }

        const supportedSources = [
            chat_completion_sources.OPENAI,
            chat_completion_sources.CUSTOM,
            chat_completion_sources.MISTRALAI,
            chat_completion_sources.CLAUDE,
            chat_completion_sources.OPENROUTER,
            chat_completion_sources.AIMLAPI,
            chat_completion_sources.GROQ,
            chat_completion_sources.COHERE,
            chat_completion_sources.DEEPSEEK,
            chat_completion_sources.MAKERSUITE,
            chat_completion_sources.VERTEXAI,
            chat_completion_sources.AI21,
            chat_completion_sources.XAI,
            chat_completion_sources.POLLINATIONS,
            chat_completion_sources.MOONSHOT,
            chat_completion_sources.FIREWORKS,
            chat_completion_sources.COMETAPI,
            chat_completion_sources.CHUTES,
            chat_completion_sources.ELECTRONHUB,
            chat_completion_sources.AZURE_OPENAI,
            chat_completion_sources.ZAI,
            chat_completion_sources.SILICONFLOW,
            chat_completion_sources.NANOGPT,
            chat_completion_sources.WORKERS_AI,
            chat_completion_sources.MINIMAX,
        ];
        return supportedSources.includes(settings.chat_completion_source);
    }

    /**
     * Checks if tool calls can be performed for the current settings and generation type.
     * @param {string} type Generation type
     * @param {ChatCompletionSettings} settings Optional chat completion settings
     * @param {string} model Optional model name
     * @returns {boolean} Whether tool calls can be performed for the given type
     */
    static canPerformToolCalls(type, settings = null, model = null) {
        settings = settings ?? oai_settings;
        model = model ?? getChatCompletionModel(settings);
        const noToolCallTypes = ['impersonate', 'quiet', 'continue'];
        const isSupported = ToolManager.isToolCallingSupported(settings, model);
        return isSupported && !noToolCallTypes.includes(type);
    }

    /**
     * Utility function to get tool calls from the response data.
     * @param {any} data Response data
     * @returns {any[]} Tool calls from the response data
     */
    static #getToolCallsFromData(data) {
        const getRandomId = () => Math.random().toString(36).substring(2);
        const isClaudeToolCall = c => Array.isArray(c) ? c.filter(x => x).every(isClaudeToolCall) : c?.input && c?.name && c?.id;
        const isGoogleToolCall = c => Array.isArray(c) ? c.filter(x => x).every(isGoogleToolCall) : c?.name && c?.args;
        const convertClaudeToolCall = c => ({ id: c.id, function: { name: c.name, arguments: c.input } });
        const convertGoogleToolCall = (c, signature = null) => ({ id: getRandomId(), function: { name: c.name, arguments: c.args }, signature });

        // Parsed tool calls from streaming data
        if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0])) {
            if (isClaudeToolCall(data[0])) {
                return data[0].filter(x => x).map(convertClaudeToolCall);
            }

            if (isGoogleToolCall(data[0])) {
                return data[0].filter(x => x).map((c) => convertGoogleToolCall(c, c.thoughtSignature));
            }

            if (typeof data[0]?.[0]?.tool_calls === 'object') {
                return Array.isArray(data[0]?.[0]?.tool_calls) ? data[0][0].tool_calls : [data[0][0].tool_calls];
            }

            return data[0];
        }

        // Google AI Studio tool calls
        if (Array.isArray(data?.responseContent?.parts)) {
            return data.responseContent.parts.filter(p => p.functionCall).map(p => convertGoogleToolCall(p.functionCall, p.thoughtSignature));
        }

        // Parsed tool calls from non-streaming data
        if (Array.isArray(data?.choices)) {
            // Find a choice with 0-index
            const choice = data.choices.find(choice => choice.index === 0);

            if (choice && typeof choice.message === 'object' && Array.isArray(choice.message.tool_calls)) {
                // Add OpenRouter signatures
                if (Array.isArray(choice.message.reasoning_details)) {
                    for (const toolCall of choice.message.tool_calls) {
                        const reasoningDetail = choice.message.reasoning_details.find(rd => rd.id === toolCall.id);
                        if (reasoningDetail && reasoningDetail.type === 'reasoning.encrypted' && reasoningDetail.data) {
                            toolCall.signature = reasoningDetail.data;
                        }
                    }
                }

                return choice.message.tool_calls;
            }
        }

        // Claude tool calls to OpenAI tool calls
        if (Array.isArray(data?.content)) {
            const content = data.content.filter(c => c.type === 'tool_use').map(convertClaudeToolCall);

            if (content) {
                return content;
            }
        }

        // Cohere tool calls
        if (typeof data?.message?.tool_calls === 'object') {
            return Array.isArray(data?.message?.tool_calls) ? data.message.tool_calls : [data.message.tool_calls];
        }
    }

    /**
     * Checks if the response data contains tool calls.
     * @param {object} data Response data
     * @returns {boolean} Whether the response data contains tool calls
     */
    static hasToolCalls(data) {
        const toolCalls = ToolManager.#getToolCallsFromData(data);
        return Array.isArray(toolCalls) && toolCalls.length > 0;
    }

    /**
     * Checks if the response data calls a stealth tool.
     * @param {object} data Response data
     * @returns {boolean} Whether at least one of the called tools is a stealth tool
     */
    static hasStealthToolCalls(data) {
        const toolCalls = ToolManager.#getToolCallsFromData(data);
        return Array.isArray(toolCalls) && toolCalls.some(call => ToolManager.isStealthTool(call?.function?.name));
    }

    /**
     * Check for function tool calls in the response data and invoke them.
     * @param {any} data Reply data
     * @param {object} [options] Options
     * @param {string?} [options.reasoningText] Reasoning that came with the tool calls
     * @param {AbortSignal} [options.signal] Stops the running tool and skips the rest
     * @param {ReadonlyMap<string, string>?} [options.offeredTools] What the model was offered for this reply, see getSentTools(). Calls of other tools of servers do not run then.
     * @param {((calls: (ToolInvocation|PendingToolInvocation)[]) => any)?} [options.onProgress] Shows the calls made so far, with the running one last. That one starts when this is done. Replaces the toasts, except for stealth tools.
     * @returns {Promise<ToolInvocationResult>} Successful tool invocations
     */
    static async invokeFunctionTools(data, { reasoningText = null, signal = new AbortController().signal, offeredTools = null, onProgress = null } = {}) {
        /** @type {ToolInvocationResult} */
        const result = {
            invocations: [],
            errors: [],
            stealthCalls: [],
        };
        const toolCalls = ToolManager.#getToolCallsFromData(data);

        if (!Array.isArray(toolCalls)) {
            return result;
        }

        for (const toolCall of toolCalls) {
            if (!toolCall || !toolCall.function || typeof toolCall.function !== 'object') {
                continue;
            }

            console.log('[ToolManager] Function tool call:', toolCall);
            const id = toolCall.id;
            const parameters = toolCall.function.arguments;
            const name = toolCall.function.name;
            const displayName = ToolManager.getDisplayName(name);
            const isStealth = ToolManager.isStealthTool(name);
            const extension = ToolManager.getToolExtension(name);
            const connection = this.#tools.get(name)?.connection?.name;
            const baseInvocation = { id, displayName, name, parameters: stringify(parameters), signature: toolCall.signature || null, reasoning: reasoningText || null, ...(extension && { extension }), ...(connection && { connection }) };

            // The model needs a result for every call, also for those that never ran
            const skipCall = () => isStealth
                ? result.stealthCalls.push(name)
                : result.invocations.push({ ...baseInvocation, result: STOP_NOTE.NOT_RUN, error: true, stopped: true });
            if (signal.aborted) {
                skipCall();
                continue;
            }

            const message = await ToolManager.formatToolCallMessage(name, parameters);
            const showProgress = onProgress && !isStealth;
            /** @type {import('./tool-questions.js').AnsweredQuestion[]} */
            const questions = [];
            const updateProgress = () => showProgress && onProgress([...result.invocations, { ...baseInvocation, result: '', pending: true, message, questions }]);
            await updateProgress();
            // Saving the chat takes a moment, and the user may have stopped the reply meanwhile
            if (signal.aborted) {
                skipCall();
                continue;
            }
            const toast = !showProgress && message && toastr.info(message, 'Tool Calling', { timeOut: 0 });
            const problem = ToolManager.#getProblem(name, offeredTools);
            const toolResult = problem
                ? new ToolResult(problem, { isError: true })
                : await ToolManager.#runTool(name, parameters, { signal, toolCallId: id }, question => {
                    questions.push(question);
                    updateProgress();
                });
            toast && toastr.clear(toast);
            console.log('[ToolManager] Function tool result:', result);
            const asked = questions.length ? { questions } : {};

            // Handle tool errors — still create an invocation so the LLM sees the failure
            if (toolResult instanceof Error) {
                const stopped = signal.aborted;
                !stopped && result.errors.push(toolResult);
                if (isStealth) {
                    result.stealthCalls.push(name);
                } else {
                    result.invocations.push({
                        ...baseInvocation,
                        ...asked,
                        result: stopped ? toolResult.message : toolResult.toString(),
                        error: true,
                        ...(stopped && { stopped }),
                    });
                }
                continue;
            }

            // Don't save stealth tool invocations
            if (isStealth) {
                result.stealthCalls.push(name);
                continue;
            }

            const { text, blocks, isError, links } = toolResult;
            result.invocations.push({ ...baseInvocation, ...asked, result: text, error: isError, ...(blocks.length && { blocks }), ...(links.length && { links }) });
        }

        return result;
    }

    /**
     * Groups tool names by count.
     * @param {string[]} toolNames Tool names
     * @returns {string} Grouped tool names
     */
    static #groupToolNames(toolNames) {
        const toolCounts = toolNames.reduce((acc, name) => {
            acc[name] = (acc[name] || 0) + 1;
            return acc;
        }, {});
        return Object.entries(toolCounts).map(([name, count]) => count > 1 ? `${name} (${count})` : name).join(', ');
    }

    /**
     * Formats a message with tool invocations.
     * @param {ToolInvocation[]} invocations Tool invocations.
     * @returns {string} Formatted message with tool invocations.
     */
    static formatToolInvocationMessage(invocations) {
        const data = structuredClone(invocations);
        const detailsElement = document.createElement('details');
        const summaryElement = document.createElement('summary');
        const preElement = document.createElement('pre');
        const codeElement = document.createElement('code');
        codeElement.classList.add('language-json');
        data.forEach(i => {
            delete i.blocks;
            delete i.links;
            delete i.questions;
            delete i.extension;
            delete i.connection;
            i.parameters = tryParse(i.parameters);
            i.result = tryParse(i.result);
        });
        codeElement.textContent = JSON.stringify(data, null, 2);
        const toolNames = data.map(i => i.displayName || i.name);
        summaryElement.textContent = `Tool calls: ${this.#groupToolNames(toolNames)}`;
        preElement.append(codeElement);
        detailsElement.append(summaryElement, preElement);
        return detailsElement.outerHTML;
    }

    /**
     * Adds tool calls to the active swipe of an assistant message, together with what the model wrote before them.
     * @param {ChatMessage} assistantMessage The message
     * @param {ToolInvocation[]} invocations Tool invocations
     * @param {import('./openai.js').GenerationConnection} [connection] Connection that called the tools, defaults to the selected one
     */
    static #addToMessage(assistantMessage, invocations, connection = undefined) {
        const extra = assistantMessage.extra ??= {};
        extra.swipe_tool_calls ??= [];
        extra.swipe_tool_calls.push({
            // '...' is the placeholder shown while nothing has been written yet
            text: assistantMessage.mes === '...' ? '' : assistantMessage.mes,
            ...(extra.display_text && { display_text: extra.display_text }),
            ...(extra.reasoning && { reasoning: extra.reasoning }),
            ...(extra.reasoning_display_text && { reasoning_display_text: extra.reasoning_display_text }),
            ...(extra.reasoning_signature && { reasoning_signature: extra.reasoning_signature }),
            tool_invocations: invocations,
            api: getGeneratingApi(connection),
            model: getGeneratingModel(null, connection),
        });
        assistantMessage.mes = '';
        extra.reasoning = '';
        extra.reasoning_duration = null;
        extra.reasoning_signature = null;
        delete extra.display_text;
        delete extra.reasoning_display_text;
    }

    /**
     * Creates what is saved of a message while its tools are running. The message itself stays as it is.
     * @param {ChatMessage} message Assistant message
     * @param {(ToolInvocation|PendingToolInvocation)[]} calls The calls so far, with the running one last
     * @param {import('./openai.js').GenerationConnection} [connection] Connection that called the tools, defaults to the selected one
     * @returns {ChatMessage} Copy that has the calls, the running one without a known result
     */
    static createInterruptedMessage(message, calls, connection = undefined) {
        const copy = structuredClone(message);
        ToolManager.#addToMessage(copy, calls.map(call => {
            if (!('pending' in call)) {
                return call;
            }
            const interrupted = { ...call, result: 'SillyTavern was closed before this tool was done, so its result is not known. It may have taken effect.', error: true, stopped: true };
            delete interrupted.pending;
            delete interrupted.message;
            return interrupted;
        }), connection);
        const swipeInfo = copy.swipe_info?.[copy.swipe_id];
        if (swipeInfo && typeof copy.swipes?.[copy.swipe_id] === 'string') {
            copy.swipes[copy.swipe_id] = copy.mes;
            swipeInfo.extra = structuredClone(copy.extra);
        }
        return copy;
    }

    /**
     * Saves function tool invocations to the active swipe of an assistant message, or to the chat as a message of their own.
     * An assistant message also hands over what the model wrote before the calls, so it is empty and ready for the rest of the reply.
     * @param {ToolInvocation[]} invocations Successful tool invocations
     * @param {ChatMessage?} assistantMessage Assistant message whose active swipe owns these invocations
     * @param {import('./openai.js').GenerationConnection} [connection] Connection that called the tools, defaults to the selected one
     */
    static async saveFunctionToolInvocations(invocations, assistantMessage = null, connection = undefined) {
        if (!Array.isArray(invocations) || invocations.length === 0) {
            return;
        }
        if (assistantMessage) {
            ToolManager.#addToMessage(assistantMessage, invocations, connection);
            await eventSource.emit(event_types.TOOL_CALLS_PERFORMED, invocations);
            return;
        }
        const message = {
            name: systemUserName,
            force_avatar: system_avatar,
            is_system: true,
            is_user: false,
            mes: ToolManager.formatToolInvocationMessage(invocations),
            extra: {
                isSmallSys: true,
                tool_invocations: invocations,
                api: getGeneratingApi(connection),
                model: getGeneratingModel(null, connection),
            },
        };
        chat.push(message);
        await eventSource.emit(event_types.TOOL_CALLS_PERFORMED, invocations);
        addOneMessage(message);
        await eventSource.emit(event_types.TOOL_CALLS_RENDERED, invocations);
        await saveChatConditional();
    }

    /**
     * Shows an error message for tool calls.
     * @param {Error[]} errors Errors that occurred during tool invocation
     * @returns {void}
     */
    static showToolCallError(errors) {
        toastr.error(t`An error occurred while invoking function tools. Click here for more details.`, 'Tool Calling', {
            onclick: () => Popup.show.text('Tool Calling Errors', DOMPurify.sanitize(errors.map(e => `${e.cause}: ${e.message}`).join('<br>'))),
            timeOut: 5000,
        });
    }

    static initToolSlashCommands() {
        const toolsEnumProvider = () => ToolManager.tools.map(tool => {
            const toolOpenAI = tool.toFunctionOpenAI();
            return new SlashCommandEnumValue(toolOpenAI.function.name, toolOpenAI.function.description, enumTypes.enum, enumIcons.closure);
        });

        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'tools-list',
            aliases: ['tool-list'],
            helpString: 'Gets a list of all registered tools in the OpenAI function JSON format. Use the <code>return</code> argument to specify the return value type.',
            returns: 'A list of all registered tools.',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'return',
                    description: 'The way how you want the return value to be provided',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'none',
                    enumList: slashCommandReturnHelper.enumList({ allowObject: true }),
                    forceEnum: true,
                }),
            ],
            callback: async (args) => {
                /** @type {any} */
                const returnType = String(args?.return ?? 'popup-html').trim().toLowerCase();
                const objectToStringFunc = (tools) => Array.isArray(tools) ? tools.map(x => x.toString()).join('\n\n') : tools.toString();
                const tools = ToolManager.tools.map(tool => tool.toFunctionOpenAI());
                return await slashCommandReturnHelper.doReturn(returnType ?? 'popup-html', tools ?? [], { objectToStringFunc });
            },
        }));

        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'tools-invoke',
            aliases: ['tool-invoke'],
            helpString: 'Invokes a registered tool by name. The <code>parameters</code> argument MUST be a JSON-serialized object.',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'parameters',
                    description: 'The parameters to pass to the tool.',
                    typeList: [ARGUMENT_TYPE.DICTIONARY],
                    isRequired: true,
                    acceptsMultiple: false,
                }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'The name of the tool to invoke.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                    acceptsMultiple: false,
                    forceEnum: true,
                    enumProvider: toolsEnumProvider,
                }),
            ],
            callback: async (args, name) => {
                const { parameters } = args;

                const result = await ToolManager.invokeFunctionTool(String(name), parameters);
                if (result instanceof Error) {
                    throw result;
                }

                return result;
            },
        }));

        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'tools-register',
            aliases: ['tool-register'],
            helpString: `<div>Registers a new tool with the tool registry.</div>
                <ul>
                    <li>The <code>parameters</code> argument MUST be a JSON-serialized object with a valid JSON schema.</li>
                    <li>The unnamed argument MUST be a closure that accepts the function parameters as local script variables.</li>
                </ul>
                <div>See <a target="_blank" href="https://json-schema.org/learn/">json-schema.org</a> and <a target="_blank" href="https://platform.openai.com/docs/guides/function-calling">OpenAI Function Calling</a> for more information.</div>
                <div>Example:</div>
                <pre><code>/let key=echoSchema
{
    "$schema": "http://json-schema.org/draft-04/schema#",
    "type": "object",
    "properties": {
        "message": {
            "type": "string",
            "description": "The message to echo."
        }
    },
    "required": [
        "message"
    ]
}
||
/tools-register name=Echo description="Echoes a message. Call when the user is asking to repeat something" parameters={{var::echoSchema}} {: /echo {{var::arg.message}} :}</code></pre>`,
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'name',
                    description: 'The name of the tool.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                    acceptsMultiple: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'description',
                    description: 'A description of what the tool does.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                    acceptsMultiple: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'parameters',
                    description: 'The parameters for the tool.',
                    typeList: [ARGUMENT_TYPE.DICTIONARY],
                    isRequired: true,
                    acceptsMultiple: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'displayName',
                    description: 'The display name of the tool.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                    acceptsMultiple: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'formatMessage',
                    description: 'The closure to be executed to format the tool call message. Must return a string.',
                    typeList: [ARGUMENT_TYPE.CLOSURE],
                    isRequired: true,
                    acceptsMultiple: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'shouldRegister',
                    description: 'The closure to be executed to determine if the tool should be registered. Must return a boolean.',
                    typeList: [ARGUMENT_TYPE.CLOSURE],
                    isRequired: false,
                    acceptsMultiple: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'stealth',
                    description: 'If true, a tool call result will not be shown in the chat and no follow-up generation will be performed.',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    isRequired: false,
                    acceptsMultiple: false,
                    defaultValue: String(false),
                }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'The closure to be executed when the tool is invoked.',
                    typeList: [ARGUMENT_TYPE.CLOSURE],
                    isRequired: true,
                    acceptsMultiple: false,
                }),
            ],
            callback: async (args, action) => {
                /**
                 * Converts a slash command closure to a function.
                 * @param {SlashCommandClosure} action Closure to convert to a function
                 * @param {function(any): any} convertResult Function to convert the result
                 * @returns {function} Function that executes the closure
                 */
                function closureToFunction(action, convertResult) {
                    return async (args) => {
                        const localClosure = action.getCopy();
                        localClosure.onProgress = () => { };
                        const scope = localClosure.scope;
                        if (typeof args === 'object' && args !== null) {
                            assignNestedVariables(scope, args, 'arg');
                        } else if (typeof args !== 'undefined') {
                            scope.letVariable('arg', args);
                        }
                        const result = await localClosure.execute();
                        return convertResult(result.pipe);
                    };
                }

                const { name, displayName, description, parameters, formatMessage, shouldRegister, stealth } = args;

                if (!(action instanceof SlashCommandClosure)) {
                    throw new Error('The unnamed argument must be a closure.');
                }
                if (typeof name !== 'string' || !name) {
                    throw new Error('The "name" argument must be a non-empty string.');
                }
                if (typeof description !== 'string' || !description) {
                    throw new Error('The "description" argument must be a non-empty string.');
                }
                if (typeof parameters !== 'string' || !isJson(parameters)) {
                    throw new Error('The "parameters" argument must be a JSON-serialized object.');
                }
                if (displayName && typeof displayName !== 'string') {
                    throw new Error('The "displayName" argument must be a string.');
                }
                if (formatMessage && !(formatMessage instanceof SlashCommandClosure)) {
                    throw new Error('The "formatMessage" argument must be a closure.');
                }
                if (shouldRegister && !(shouldRegister instanceof SlashCommandClosure)) {
                    throw new Error('The "shouldRegister" argument must be a closure.');
                }

                const actionFunc = closureToFunction(action, x => x);
                const formatMessageFunc = formatMessage instanceof SlashCommandClosure ? closureToFunction(formatMessage, x => String(x)) : null;
                const shouldRegisterFunc = shouldRegister instanceof SlashCommandClosure ? closureToFunction(shouldRegister, x => isTrueBoolean(x)) : null;

                ToolManager.registerFunctionTool({
                    name: String(name ?? ''),
                    displayName: String(displayName ?? ''),
                    description: String(description ?? ''),
                    parameters: JSON.parse(parameters ?? '{}'),
                    action: actionFunc,
                    formatMessage: formatMessageFunc,
                    shouldRegister: shouldRegisterFunc,
                    stealth: stealth && isTrueBoolean(String(stealth)),
                });

                return '';
            },
        }));

        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'tools-unregister',
            aliases: ['tool-unregister'],
            helpString: 'Unregisters a tool from the tool registry.',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'The name of the tool to unregister.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                    acceptsMultiple: false,
                    forceEnum: true,
                    enumProvider: toolsEnumProvider,
                }),
            ],
            callback: async (_, name) => {
                if (typeof name !== 'string' || !name) {
                    throw new Error('The unnamed argument must be a non-empty string.');
                }

                ToolManager.unregisterFunctionTool(name);
                return '';
            },
        }));
    }
}
