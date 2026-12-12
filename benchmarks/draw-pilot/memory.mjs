import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const psArgs = ['-A', '-o', 'pid=,ppid=,rss='];
const settleMs = 1000;

export const memoryMetric = {
    name: 'Chromium process-tree RSS',
    unit: 'KiB',
    command: ['/bin/ps', ...psArgs],
    settleMs,
};

export function probePageMemory(page) {
    return page.evaluate(async () => {
        const exposed = typeof performance.measureUserAgentSpecificMemory === 'function';
        const probe = { crossOriginIsolated, exposed };
        if (!exposed) return { ...probe, status: 'missing' };
        let timer;
        try {
            const result = await Promise.race([
                performance.measureUserAgentSpecificMemory(),
                new Promise(resolve => { timer = setTimeout(resolve, 5000); }),
            ]);
            return result ? { ...probe, status: 'returned', bytes: result.bytes } : { ...probe, status: 'timeout' };
        } catch ({ name, message }) {
            return { ...probe, status: 'rejected', name, message };
        } finally {
            clearTimeout(timer);
        }
    });
}

export async function sampleBrowserRss(browser, page) {
    await page.evaluate(() => pilot.settleForMemory());
    await delay(settleMs);
    const cdp = await browser.newBrowserCDPSession();
    try {
        const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
        const root = processInfo.find(process => process.type === 'browser');
        assert.ok(root && processInfo.some(process => process.type === 'renderer') && processInfo.some(process => process.type === 'GPU'),
            'Expected Chromium browser, renderer, and GPU processes in the DevTools census');

        const output = execFileSync('/bin/ps', psArgs, { encoding: 'utf8' });
        const sampledAt = new Date().toISOString();
        const processes = output.trim().split('\n').map(line => {
            const [pid, ppid, rssKiB] = line.trim().split(/\s+/).map(Number);
            assert.ok([pid, ppid, rssKiB].every(Number.isSafeInteger), 'Could not parse ps PID, PPID, and RSS');
            return { pid, ppid, rssKiB };
        });
        const types = new Map(processInfo.map(({ id, type }) => [id, type]));
        const tree = [processes.find(process => process.pid === root.id)];
        assert.ok(tree[0], `Chromium browser PID ${root.id} is missing from ps`);
        for (const { pid } of tree) tree.push(...processes.filter(process => process.ppid === pid));
        for (const { id, type } of processInfo) {
            assert.ok(tree.some(process => process.pid === id), `Chromium ${type} PID ${id} is missing from the ps tree`);
        }
        assert.ok(tree.every(process => process.rssKiB > 0), 'Expected positive RSS for every Chromium tree process');
        return {
            sampledAt,
            browserPid: root.id,
            rssKiB: tree.reduce((sum, process) => sum + process.rssKiB, 0),
            processes: tree.map(process => ({ ...process, type: types.get(process.pid) ?? 'unclassified' })),
        };
    } finally {
        await cdp.detach();
    }
}
