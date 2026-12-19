---
name: st-ui-text
description: MANDATORY for every text a SillyTavern user can see. Load this BEFORE you write, change or review even one label, button, tooltip, title, placeholder, setting hint, toast, popup, error message, or slash command help or argument description, in core or in an extension. Load it even if the task never mentions text, because almost every feature adds some. The wording you write by default is wrong for this project. Not for documentation pages, code comments or prompts for a model.
---

# Text in the interface

SillyTavern's interface is neutral, objective and concise. It names things and states what they do.

**Your default wording does not fit, even if it looks fine to you.** AI models write interface text that is too long, chats with the user, and reassures them about things nobody asked. People notice it at once. Follow the rules below instead of your own sense of what sounds helpful.

## The rules

1. **Say what it does. Then stop.** One sentence or a fragment. Most tooltips need fewer than 15 words.
2. **Never say what does not happen.** No "nothing else is changed", "your chats stay as they are", "this only shows it".
3. **No second sentence**, unless it states one of these:
   - data is lost, money is spent, or data is sent to somebody else
   - something is required for it to work
   - what a special value means: `0 = no limit`
4. **Leave out how it works inside**, edge cases, fallbacks, and the reason it was built this way. They belong in the documentation or the pull request.
5. **Use the words the interface already has.** Search `public/index.html` for a similar control and copy its terms and form. Do not invent friendly names for things that have one.
6. **Do not talk.** No "you can", "simply", "just", "feel free", "don't worry". No controls that act like people: a setting does not "know", "want", "listen" or "wait for you".

| Text | Form | Example |
| --- | --- | --- |
| Label, button | 1 to 4 words, no period | `Connection Profile`, `Delete` |
| Tooltip of a button | Starts with a verb, no period | `Continue the last message` |
| Tooltip or hint of a setting | What it does when it is on | `Automatically select a background based on the chat context` |
| Toast | What happened, or what is missing | `No character selected.` |
| Error | What failed, then the fix if there is one | `Could not load chat data. Try reloading the page.` |
| Confirmation | The question, then what is lost | `Delete this preset? This action cannot be undone.` |
| Slash command help | Starts with a verb, states the result | `Sets the background. Returns the current one if no name is given.` |
| Command argument | A fragment, lower case | `name of the profile` |

If the label already says it, the tooltip is not needed. Icon-only controls always need one. A popup does not repeat its heading in its text.

## Patterns to delete on sight

| You wrote | Write |
| --- | --- |
| The highest one wins. Each one changes only the settings it has. | Profiles higher in the list take priority. |
| It has only the settings you choose here. On top of another profile, it changes these and nothing else. | Contains only the selected settings. |
| Lets a model choose one of the profiles. The profile is only returned, not selected. | Returns the profile chosen by the model. |
| Turn this off to pause. Memories stay, and what you write meanwhile is learned when you turn it on again. | Learn new memories automatically |
| Wants to use: Search. This only tells you, it allows nothing. | Requested tools: Search |
| This extension does not describe itself. | No description available. |
| Kept by the SillyTavern team. | Maintained by the SillyTavern team. |
| It will be off after a reload. | Reload to disable. |
| Nothing is sent until you switch such a feature on. | *(delete it)* |

The same habits in general: "X, not Y", "only X, nothing else", "X stays as it is", "either X or Y, depending on", "this does not mean that", "on its own", "for now", two short sentences where the second one softens the first, and sentences that start with "It" or "This" and repeat the label.

## Keep what matters

Short is not the same as vague. These stay, once and plainly:

- **What the control does.** If it depends on a condition, the condition is the point: `Run only if the answer is yes`.
- **Loss.** What is deleted or replaced, and that it cannot be undone.
- **Privacy.** Which data is sent to whom, or ends up in a file that people share: `Contains server addresses and names.` Say what it contains, not only what it does not.
- **Cost, code that runs, and missing requirements.**
- **For commands:** what an empty result means, if a script has to tell it apart.
- Numbers, units, names and limits, exactly. Never write a fact that you did not find in the code.

## Do this every time

1. Write the feature.
2. **List every visible string you added or changed**, with the place it appears in. Include strings in JavaScript, toasts, popups, errors and command help.
3. Read each one as a user who sees only that control and knows nothing about the task. For every sentence ask: **would the user do anything differently without it?** If not, delete it.
4. Rewrite what is left with the rules above. Expect to change most of your first version. If you changed nothing, read the list again.
5. Compare with [Keep what matters](#keep-what-matters). Put back what you cut too much.
6. Show the final list to the person you work for, so they can judge the wording without reading the code.

When you are asked to review text, do steps 2 to 6 for the existing strings.

## Do not break translations

- Every string goes through `data-i18n` or ``t`...` ``. See [Translation](../../../public/AGENTS.md#translation).
- The English text is often the key. If you reword a string, change its `data-i18n` key with it.
- Reword your own new strings freely. Leave released strings alone unless the task is about them, because every translation in `public/locales/` depends on the old text. If you do reword one, rename its key in those files too.
