import { describe, expect, it } from 'vitest';

import { ConcurrencyLimiter } from './concurrency-limiter.js';

type Deferred = { promise: Promise<void>; resolve: () => void };

function deferred(): Deferred {
    let resolve!: () => void;
    const promise: Promise<void> = new Promise<void>((done: () => void): void => {
        resolve = done;
    });

    return { promise, resolve };
}

async function settle(): Promise<void> {
    await new Promise<void>((resolve: () => void): void => {
        setImmediate(resolve);
    });
}

describe('ConcurrencyLimiter', () => {
    let running: number;
    let maxRunning: number;
    let started: number;

    /** Starts a task that runs until its deferred is resolved */
    function start(sut: ConcurrencyLimiter): Deferred & { done: Promise<number> } {
        const blocker: Deferred = deferred();
        const done: Promise<number> = sut.run(async (): Promise<number> => {
            started++;
            running++;
            maxRunning = Math.max(maxRunning, running);
            await blocker.promise;
            running--;
            return started;
        });

        return { ...blocker, done };
    }

    function reset(): void {
        running = 0;
        maxRunning = 0;
        started = 0;
    }

    it('should run at most limit tasks at the same time and start waiting ones in order', async () => {
        reset();
        const sut: ConcurrencyLimiter = new ConcurrencyLimiter(2);

        const tasks: (Deferred & { done: Promise<number> })[] = [start(sut), start(sut), start(sut), start(sut)];
        await settle();

        expect(started).toBe(2);

        tasks[0]!.resolve();
        await settle();

        expect(started).toBe(3);

        tasks.forEach((task: Deferred) => task.resolve());
        await Promise.all(tasks.map((task: { done: Promise<number> }) => task.done));

        expect(maxRunning).toBe(2);
        expect(started).toBe(4);
    });

    it('should free the slot when a task fails', async () => {
        reset();
        const sut: ConcurrencyLimiter = new ConcurrencyLimiter(1);

        const failing: Promise<never> = sut.run(() => Promise.reject(new Error('boom')));
        const next: Deferred & { done: Promise<number> } = start(sut);

        await expect(failing).rejects.toThrow('boom');
        await settle();
        expect(started).toBe(1);

        next.resolve();
        await next.done;
    });

    it('should start waiting tasks immediately when the limit is raised', async () => {
        reset();
        const sut: ConcurrencyLimiter = new ConcurrencyLimiter(1);
        const tasks: (Deferred & { done: Promise<number> })[] = [start(sut), start(sut), start(sut)];
        await settle();

        sut.setLimit(3);
        await settle();

        expect(started).toBe(3);

        tasks.forEach((task: Deferred) => task.resolve());
        await Promise.all(tasks.map((task: { done: Promise<number> }) => task.done));
    });

    it('should only start new tasks below a lowered limit without interrupting running ones', async () => {
        reset();
        const sut: ConcurrencyLimiter = new ConcurrencyLimiter(3);
        const tasks: (Deferred & { done: Promise<number> })[] = [start(sut), start(sut), start(sut), start(sut)];
        await settle();
        expect(started).toBe(3);

        sut.setLimit(1);
        tasks[0]!.resolve();
        tasks[1]!.resolve();
        await settle();

        // Still one task running, which already uses the lowered limit
        expect(started).toBe(3);

        tasks[2]!.resolve();
        await settle();

        expect(started).toBe(4);

        tasks[3]!.resolve();
        await Promise.all(tasks.map((task: { done: Promise<number> }) => task.done));
    });
});
