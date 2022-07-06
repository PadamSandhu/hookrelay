const apiOrigin = process.env.HOOKRELAY_API_ORIGIN || 'http://127.0.0.1:4100';

module.exports = {
  reactStrictMode: true,
  async rewrites() {
    return [
      {
        source: '/api/trpc/:path*',
        destination: `${apiOrigin}/api/trpc/:path*`
      },
      {
        source: '/v1/:path*',
        destination: `${apiOrigin}/v1/:path*`
      },
      {
        source: '/health',
        destination: `${apiOrigin}/health`
      }
    ];
  }
};
