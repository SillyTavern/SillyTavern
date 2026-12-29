// Posts the comment configured for a label that was just added to an issue or pull request,
// then applies the configured action (close/open) and locking (lock/unlock).
// Runs from `actions/github-script`; the config is read from the checked-out base branch.
//
// Config shape (see `.github/issues-auto-comments.json` and `.github/pr-auto-comments.json`):
// { "labels": [ { "name": "<label>", "labeled": { "issue"|"pr": {
//     "body": "<text>", "action": "close"|"open", "close_reason": "completed"|"not_planned"|"duplicate",
//     "locking": "lock"|"unlock", "lock_reason": "<reason>" } } } ] }
// `close_reason` only applies to issues.
//
// Bodies may use `{{ issue.user.login }}`, `{{ pull_request.user.login }}` and `{{ sender.login }}`.
// Nothing else from the event is ever inserted into a body.

const fs = require('node:fs');

const LOCK_REASONS = ['off-topic', 'too heated', 'resolved', 'spam'];
const CLOSE_REASONS = ['completed', 'not_planned', 'duplicate'];

/**
 * Replaces the supported placeholders. Logins only contain letters, digits, '-' and '[bot]'.
 * @param {string} body
 * @param {Record<string, string>} values
 */
function renderBody(body, values) {
    return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key) => values[key] ?? '');
}

/**
 * @param {object} args
 * @param {import('@octokit/rest').Octokit} args.github
 * @param {object} args.context
 * @param {object} args.core
 * @param {string} args.configPath
 */
module.exports = async ({ github, context, core, configPath }) => {
    const payload = context.payload;
    const isPullRequest = Boolean(payload.pull_request);
    const item = isPullRequest ? payload.pull_request : payload.issue;
    const eventType = isPullRequest ? 'pr' : 'issue';
    const labelName = payload.label?.name;

    if (payload.action !== 'labeled' || !labelName || !item) {
        core.info('Not a label-added event, nothing to do.');
        return;
    }

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const entry = config.labels.find(label => label.name === labelName)?.labeled?.[eventType];
    if (!entry) {
        core.info(`No comment configured for '${labelName}' on ${eventType}s.`);
        return;
    }

    const target = { ...context.repo, issue_number: item.number };

    if (entry.locking === 'unlock') {
        await github.rest.issues.unlock(target);
    }
    const locked = entry.locking === 'unlock' ? false : item.locked;

    if (entry.body && !locked) {
        const body = renderBody(entry.body, {
            'issue.user.login': isPullRequest ? '' : item.user.login,
            'pull_request.user.login': isPullRequest ? item.user.login : '',
            'sender.login': payload.sender.login,
        });

        // Do not repeat the comment when the label is removed and added again
        const comments = await github.paginate(github.rest.issues.listComments, { ...target, per_page: 100 });
        const alreadyPosted = comments.some(comment => comment.user?.type === 'Bot' && comment.body?.trim() === body.trim());
        if (alreadyPosted) {
            core.info(`Comment for '${labelName}' was already posted, not posting again.`);
        } else {
            const { data } = await github.rest.issues.createComment({ ...target, body });
            core.info(`Posted comment for '${labelName}': ${data.html_url}`);
        }
    }

    if (entry.action === 'close' && item.state !== 'closed') {
        const reason = !isPullRequest && CLOSE_REASONS.includes(entry.close_reason) ? { state_reason: entry.close_reason } : {};
        await github.rest.issues.update({ ...target, state: 'closed', ...reason });
        core.info('Closed.');
    } else if (entry.action === 'open' && item.state !== 'open') {
        await github.rest.issues.update({ ...target, state: 'open' });
        core.info('Reopened.');
    }

    if (entry.locking === 'lock' && !item.locked) {
        const lock_reason = LOCK_REASONS.includes(entry.lock_reason) ? entry.lock_reason : 'resolved';
        await github.rest.issues.lock({ ...target, lock_reason });
        core.info(`Locked (${lock_reason}).`);
    }
};
