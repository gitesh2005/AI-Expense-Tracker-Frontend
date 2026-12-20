import { mockToken } from './session-fixtures.js';

const accounts = new Map([
  ['privacy-first@example.invalid', 'First'],
  ['privacy-second@example.invalid', 'Second'],
]);

function reply(response, data, cacheControl = 'no-store') {
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': cacheControl });
  response.end(JSON.stringify(data));
}

export function privacyCacheFixture() {
  const sessions = new Map();
  return async (request, response, next) => {
    if (request.method === 'POST' && request.url === '/auth/login') {
      let credentials;
      try {
        let body = '';
        for await (const chunk of request) {
          body += chunk;
          if (body.length > 4096) {
            response.writeHead(413).end();
            return;
          }
        }
        credentials = JSON.parse(body);
      } catch {
        next();
        return;
      }
      const label = accounts.get(credentials?.email);
      if (label && credentials.password === 'mock-privacy-password') {
        const token = mockToken({ email: credentials.email });
        sessions.set(`Bearer ${token}`, { label, reads: 0 });
        reply(response, { token, user: { email: credentials.email } });
        return;
      }
    }

    const session = sessions.get(request.headers.authorization);
    if (request.method === 'GET' && session) {
      if (request.url === '/expenses') {
        session.reads += 1;
        reply(response, [{
          id: 'privacy-ledger',
          description: `${session.label} private expense ${session.reads}`,
          amount: 12.34,
          category: 'Food',
          expenseDate: '2026-03-04',
        }], 'private, max-age=600');
        return;
      }
      if (request.url === '/expenses/archives') {
        reply(response, [{
          id: 'privacy-archive',
          monthLabel: `${session.label} private archive`,
          totalAmount: 12.34,
        }], 'private, max-age=600');
        return;
      }
    }
    next();
  };
}
