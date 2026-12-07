/**
 * Limits how many tasks run at the same time. The limit can be changed while tasks are running or waiting:
 * a higher limit starts waiting tasks immediately, a lower one only lets new tasks start once enough running ones
 * have finished. Running tasks are never interrupted.
 */
export class ConcurrencyLimiter {
    private active: number = 0;

    private readonly waiting: (() => void)[] = [];

    public constructor(private limit: number) {}

    public setLimit(limit: number): void {
        this.limit = limit;
        this.dispatch();
    }

    public async run<T>(task: () => Promise<T>): Promise<T> {
        if (this.active < this.limit) {
            this.active++;
        } else {
            // The slot is handed over by dispatch(), which already counts it as active
            await new Promise<void>((resolve: () => void): void => {
                this.waiting.push(resolve);
            });
        }

        try {
            return await task();
        } finally {
            this.active--;
            this.dispatch();
        }
    }

    private dispatch(): void {
        while (this.active < this.limit && this.waiting.length > 0) {
            this.active++;
            this.waiting.shift()!();
        }
    }
}
