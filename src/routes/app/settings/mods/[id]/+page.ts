// Dynamic per-mod screen route: skip SSR and prerendering. The desktop
// adapter-static fallback and the web build mount it client-side after the
// installed mod list is read from the Mod Host.
export const prerender = false;
export const ssr = false;
