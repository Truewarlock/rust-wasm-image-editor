// Serves the production build with the real response headers. Usage: npm --prefix web run serve
import { serveSite } from './server.ts';

const site = await serveSite(4173);
console.log(`${site.url} (Ctrl+C to stop)`);
