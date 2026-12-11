import type { ServiceProviderID } from '../../../../shared/types/aggregate-ids.types.js';

export const DEFAULT_MAX_CONCURRENT_REQUESTS: number = 10;

export class SchulconnexPushRegistry<WasPersisted extends boolean> {
    private constructor(
        public id: Persisted<string, WasPersisted>,
        public readonly createdAt: Persisted<Date, WasPersisted>,
        public readonly updatedAt: Persisted<Date, WasPersisted>,
        public serviceProviderId: ServiceProviderID,
        public baseUrl: string,
        /** Maximum number of requests sent to the target system of the service provider at the same time */
        public maxConcurrentRequests: number,
    ) {}

    public static construct(
        id: string,
        createdAt: Date,
        updatedAt: Date,
        serviceProviderId: ServiceProviderID,
        baseUrl: string,
        maxConcurrentRequests: number,
    ): SchulconnexPushRegistry<true> {
        return new SchulconnexPushRegistry(id, createdAt, updatedAt, serviceProviderId, baseUrl, maxConcurrentRequests);
    }

    public static createNew(
        serviceProviderId: ServiceProviderID,
        baseUrl: string,
        maxConcurrentRequests: number = DEFAULT_MAX_CONCURRENT_REQUESTS,
    ): SchulconnexPushRegistry<false> {
        return new SchulconnexPushRegistry(
            undefined,
            undefined,
            undefined,
            serviceProviderId,
            baseUrl,
            maxConcurrentRequests,
        );
    }
}
