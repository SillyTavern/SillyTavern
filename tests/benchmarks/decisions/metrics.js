/**
 * Numbers for the benchmark. No side effects.
 */

/**
 * @param {number[]} values Measured values
 * @param {number} ratio 0.5 for the median
 * @returns {number|null} Value that this share of the measurements does not exceed
 */
export function percentile(values, ratio) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)];
}

/**
 * @param {number[]} values Measured values in milliseconds
 * @returns {{count: number, p50: number|null, p95: number|null, p99: number|null, max: number|null}} Summary. A percentile is null if there are too few measurements for it.
 */
export function summarizeTimes(values) {
    const round = value => value === null ? null : Math.round(value * 10) / 10;
    return {
        count: values.length,
        p50: round(percentile(values, 0.5)),
        p95: values.length >= 20 ? round(percentile(values, 0.95)) : null,
        p99: values.length >= 100 ? round(percentile(values, 0.99)) : null,
        max: round(values.length ? Math.max(...values) : null),
    };
}

/**
 * @typedef {object} Judgement
 * @property {boolean|null} expected Label. Null: people would disagree, so it is not scored.
 * @property {boolean|null} actual Answer. Null: there was none.
 * @property {number} [probability] Reported likelihood of yes
 * @property {string} [kind] What makes the condition hard
 */

/**
 * @param {Judgement[]} judgements Labelled answers
 * @returns {object} Precision, recall and what went wrong
 */
export function scoreAnswers(judgements) {
    const scored = judgements.filter(x => x.expected !== null);
    const count = (expected, actual) => scored.filter(x => x.expected === expected && x.actual === actual).length;
    const [truePositive, falsePositive, falseNegative, trueNegative] = [count(true, true), count(false, true), count(true, false), count(false, false)];
    const ratio = (part, whole) => whole ? Math.round(part / whole * 1000) / 1000 : null;
    const precision = ratio(truePositive, truePositive + falsePositive);
    // A missing answer does not activate the entry, so it counts as a missed one.
    const recall = ratio(truePositive, scored.filter(x => x.expected).length);
    return {
        scored: scored.length,
        notScored: judgements.length - scored.length,
        truePositive,
        falsePositive,
        falseNegative,
        trueNegative,
        unresolved: scored.filter(x => x.actual === null).length,
        precision,
        recall,
        f1: precision && recall ? Math.round(2 * precision * recall / (precision + recall) * 1000) / 1000 : null,
        falseActivationRate: ratio(falsePositive, scored.filter(x => !x.expected).length),
    };
}

/**
 * @param {Judgement[]} judgements Labelled answers
 * @param {number[]} thresholds Likelihoods to compare
 * @returns {object[]} Score for each of them, from the answers that have a likelihood
 */
export function compareThresholds(judgements, thresholds) {
    const known = judgements.filter(x => x.probability !== undefined);
    if (!known.length) return [];
    return thresholds.map(threshold => {
        const { precision, recall, f1, falseActivationRate } = scoreAnswers(known.map(x => ({ ...x, actual: x.probability >= threshold })));
        return { threshold, precision, recall, f1, falseActivationRate };
    });
}

/**
 * Compares reported likelihoods with how often the label was yes.
 * @param {Judgement[]} judgements Labelled answers
 * @param {number} [bins] Number of groups
 * @returns {object[]} Groups that are not empty
 */
export function getReliability(judgements, bins = 5) {
    const known = judgements.filter(x => x.probability !== undefined && x.expected !== null);
    const mean = values => Math.round(values.reduce((a, b) => a + b, 0) / values.length * 1000) / 1000;
    return Array.from({ length: bins }, (_, index) => ({ index, group: known.filter(x => Math.min(bins - 1, Math.floor(x.probability * bins)) === index) }))
        .filter(x => x.group.length)
        .map(({ index, group }) => ({ from: index / bins, to: (index + 1) / bins, count: group.length, reported: mean(group.map(x => x.probability)), actual: mean(group.map(x => Number(x.expected))) }));
}
