import { createServer } from 'vite';

export default async function startServer(config) {
  const { hostname, port } = new URL(config.projects[0].use.baseURL);
  const server = await createServer({
    define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api') },
    server: { host: hostname, port: Number(port), strictPort: true, hmr: false },
    plugins: [{
      name: 'block-unmocked-api-requests',
      configureServer(vite) {
        vite.middlewares.use('/api', (_request, response) => {
          response.writeHead(404).end('The browser test must mock this API request.');
        });
      },
    }],
  });
  try {
    await server.listen();
  } catch (error) {
    await server.close();
    throw error;
  }
  return () => server.close();
}
