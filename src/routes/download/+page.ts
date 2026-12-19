import type { PageLoad } from './$types';

export const prerender = true;

// The Modora repository exists, but no desktop releases are published yet; don't query the releases API.
// The download buttons fall back to GITHUB_RELEASES.
export const load: PageLoad = async (): Promise<{ assets: Record<string, string> }> => ({ assets: {} });
