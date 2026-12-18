import { t } from './i18n.js';
import { getSkills, isSkillLoaded, loadSkill, unloadSkill } from './skills.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { enumTypes, SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { equalsIgnoreCaseAndAccents, isTrueBoolean } from './utils.js';

/** Registers the command that uses a skill in the current chat. */
export function registerSkillCommand() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'skill',
        returns: t`names of the skills in use in this chat, as a list`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'stop',
                description: t`stop using the skill`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
                enumProvider: commonEnumProviders.boolean('trueFalse'),
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`name of the skill`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: () => getSkills().filter(skill => !skill.error).map(skill => new SlashCommandEnumValue(skill.modelName, skill.description, enumTypes.enum, enumIcons.file)),
                forceEnum: true,
            }),
        ],
        helpString: `
            <div>${t`Puts the instructions of a skill into the prompt of this chat, like the model does when it picks one itself. Without a name, it only tells what skills are in use.`}</div>
            <div>
                <strong>${t`Example:`}</strong>
                <ul>
                    <li><pre><code class="language-stscript">/skill meeting-notes</code></pre></li>
                    <li><pre><code class="language-stscript">/skill stop=true meeting-notes</code></pre></li>
                </ul>
            </div>
        `,
        callback: async (args, value) => {
            const name = String(value ?? '').trim();
            const skill = getSkills().find(x => equalsIgnoreCaseAndAccents(x.modelName, name)) ?? getSkills().find(x => equalsIgnoreCaseAndAccents(x.name, name));
            if (name && !skill) {
                toastr.warning(t`There is no skill with the name "${name}".`);
            } else if (skill) {
                try {
                    isTrueBoolean(String(args.stop)) ? unloadSkill(skill) : await loadSkill(skill);
                } catch (error) {
                    toastr.warning(error.message, skill.name);
                }
            }
            return JSON.stringify(getSkills().filter(isSkillLoaded).map(x => x.modelName));
        },
    }));
}
