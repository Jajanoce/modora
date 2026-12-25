import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// The web landing page is gone; the desktop app boots at "/app" and dev or
// preview visits to the root go straight to the app.
export const prerender = true;

export const load: PageLoad = () => {
	redirect(307, '/app');
};
