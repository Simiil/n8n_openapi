import { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
// Global cache for OpenAPI specifications
interface OpenAPICache {
	[url: string]: {
		data: any;
		timestamp: number;
		ttl: number; // Time to live in milliseconds
	};
}

const openAPICache: OpenAPICache = {};
const DEFAULT_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export async function getOpenAPISpec(
	this: ILoadOptionsFunctions | IExecuteFunctions,
	specUrl: string,
	ttl: number = DEFAULT_CACHE_TTL,
): Promise<any> {
	const now = Date.now();
	const cached = openAPICache[specUrl];
	this.logger.info('retrieve spec');
	// Check if we have a valid cached entry
	if (cached && (now - cached.timestamp) < cached.ttl) {
		return cached.data;
	}
	this.logger.info('retrieve spec, cache miss');
	// Fetch fresh data
	try {
		const response = await this.helpers.request({
			method: 'GET',
			url: specUrl,
			json: true,
		});

		// Store in cache
		openAPICache[specUrl] = {
			data: response,
			timestamp: now,
			ttl,
		};

		return response;
	} catch (error) {
		// If fetch fails and we have stale cache, return it
		if (cached) {
			return cached.data;
		}
		throw error;
	}
}

// Utility function to clear cache (useful for development or manual refresh)
export function clearOpenAPICache(url?: string): void {
	if (url) {
		delete openAPICache[url];
	} else {
		// Clear all cache entries
		Object.keys(openAPICache).forEach(key => delete openAPICache[key]);
	}
}

// Utility function to get cache statistics
export function getOpenAPICacheStats(): { totalEntries: number; entries: Array<{ url: string; age: number; ttl: number }> } {
	const now = Date.now();
	const entries = Object.entries(openAPICache).map(([url, cache]) => ({
		url,
		age: now - cache.timestamp,
		ttl: cache.ttl,
	}));

	return {
		totalEntries: entries.length,
		entries,
	};
}

// Export the cache instance for direct access if needed
export { openAPICache };
