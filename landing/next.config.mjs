/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export: served by Firebase Hosting (docket-landing) beside the
  // trade pages, help, tools and legal pages. Headers live in firebase.json.
  output: 'export',
  trailingSlash: false,
  images: {
    unoptimized: true,
  },
}

export default nextConfig
