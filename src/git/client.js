import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import { simpleGit, CheckRepoActions } from 'simple-git';

/** @type {{ AUTO: 'auto', SYSTEM: 'system', BUILTIN: 'builtin' }} */
export const GIT_BACKENDS = {
    AUTO: 'auto',
    SYSTEM: 'system',
    BUILTIN: 'builtin',
};

/** @type {boolean | undefined} */
let systemGitAvailable;

/**
 * Checks once whether a `git` binary can be run, and remembers the answer.
 * @returns {boolean}
 */
export function isSystemGitAvailable() {
    systemGitAvailable ??= spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
    return systemGitAvailable;
}

/**
 * @param {string | undefined | null} preferredBackend
 * @returns {'system' | 'builtin'}
 */
function resolveBackend(preferredBackend) {
    const backend = String(preferredBackend ?? '').trim().toLowerCase();

    if (backend === GIT_BACKENDS.BUILTIN) {
        return GIT_BACKENDS.BUILTIN;
    }

    if (backend === GIT_BACKENDS.SYSTEM && !isSystemGitAvailable()) {
        throw new Error('System git backend is configured, but no git binary was found in PATH.');
    }

    return isSystemGitAvailable() ? GIT_BACKENDS.SYSTEM : GIT_BACKENDS.BUILTIN;
}

/**
 * Pulls a repository with the system git if its tracking branch has new commits.
 * @param {string} repoPath Path to the repository
 * @returns {Promise<{ isRepo: boolean, updated: boolean, commit?: string }>}
 */
export async function pullIfBehind(repoPath) {
    const repo = simpleGit(repoPath);

    if (!await repo.checkIsRepo(CheckRepoActions.IS_REPO_ROOT)) {
        return { isRepo: false, updated: false };
    }

    await repo.fetch();
    const head = await repo.revparse(['HEAD']);
    const trackingBranch = await repo.revparse(['--abbrev-ref', '@{u}']);
    const { total } = await repo.log({ from: head, to: trackingBranch });

    if (total === 0) {
        return { isRepo: true, updated: false, commit: head };
    }

    await repo.pull();
    return { isRepo: true, updated: true, commit: await repo.revparse(['HEAD']) };
}

/**
 * @typedef {object} GitCloneOptions
 * @property {number} [depth]
 * @property {string} [branch]
 */

const SUPPORTED_CLONE_OPTIONS = new Set(['depth', 'branch']);

/**
 * @param {GitCloneOptions} [options]
 * @returns {{ depth?: number, branch?: string }}
 */
function normalizeCloneOptions(options = {}) {
    for (const key of Object.keys(options)) {
        if (!SUPPORTED_CLONE_OPTIONS.has(key)) {
            throw new Error(`Unsupported clone option: ${key}`);
        }
    }
    return { depth: options.depth, branch: options.branch };
}

/**
 * @typedef {object} GitClient
 * @property {'system' | 'builtin'} backend
 * @property {(url: string, localPath: string, options?: GitCloneOptions) => Promise<void>} clone
 */

/**
 * @param {{ backend?: string }} [options]
 * @returns {GitClient}
 */
export function createGitClient(options = {}) {
    const backend = resolveBackend(options.backend);
    if (backend === GIT_BACKENDS.SYSTEM) {
        return new SimpleGitClient();
    }

    return new IsomorphicGitClient();
}

/**
 * @implements {GitClient}
 */
class SimpleGitClient {
    constructor() {
        this.backend = GIT_BACKENDS.SYSTEM;
        this.git = simpleGit();
    }

    /**
     * @param {string} url
     * @param {string} localPath
     * @param {GitCloneOptions} [options]
     * @returns {Promise<void>}
     */
    async clone(url, localPath, options = {}) {
        const { depth, branch } = normalizeCloneOptions(options);
        /** @type {Record<string, any>} */
        const cloneOptions = {};

        if (depth !== undefined) {
            cloneOptions['--depth'] = depth;
        }

        if (branch) {
            cloneOptions['--branch'] = branch;
        }

        await this.git.clone(url, localPath, cloneOptions);
    }
}

/**
 * @implements {GitClient}
 */
class IsomorphicGitClient {
    constructor() {
        this.backend = GIT_BACKENDS.BUILTIN;
    }

    /**
     * @param {string} url
     * @param {string} localPath
     * @param {GitCloneOptions} [options]
     * @returns {Promise<void>}
     */
    async clone(url, localPath, options = {}) {
        const { depth, branch } = normalizeCloneOptions(options);

        await git.clone({
            fs,
            http,
            dir: localPath,
            url,
            depth,
            ref: branch,
            singleBranch: depth !== undefined || Boolean(branch),
        });
    }
}
