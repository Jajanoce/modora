import type { PageLoad } from './$types';

export const prerender = true;

// Modora has no public release repository yet; don't fetch upstream assets.
// The download buttons fall back to GITHUB_RELEASES.
export const load: PageLoad = async (): Promise<{ assets: Record<string, string> }> => ({ assets: {} });
