import type { NextConfig } from 'next';

// `npm run build` writes a plain static site to out/, which any web host can serve.
const config: NextConfig = { output: 'export', trailingSlash: true };
export default config;
