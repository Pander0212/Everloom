/** Secrets in the shared recap: found in the December 2026 review. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startMockLlm } from '../../../tests/mock-llm/server.js';
import { insertMemory, recallForScene, scopeOf } from '../src/services/mem.js';
import { getChat } from '../src/services/chats.js';
import { createClient, type TestClient } from './helpers.js';

let mock: Awaited<ReturnType<typeof startMockLlm>>;
let c: TestClient;
const control = (body: object) => fetch(mock.url.replace('/v1', '/__control'), { method: 'POST', body: JSON.stringify(body) });

beforeAll(async () => {
  mock = await startMockLlm();
});
afterAll(async () => mock.close());
beforeEach(async () => {
  await control({ reset: true });
  c = await createClient();
  const conn = await c.req('POST', '/api/connections', { name: 'Mock', provider: 'openai', baseUrl: mock.url, model: 'mock-story', params: { max_tokens: 300, context_size: 8192 } });
  await c.req('PATCH', '/api/settings', { roles: { main: conn.json.id } });
  await c.req('POST', '/api/personas', { name: 'Anala', isDefault: true });
});
afterEach(async () => c?.close());

const owner = () => (c.built.ctx.db.prepare('SELECT id FROM users').get() as { id: string }).id;

async function plainChat() {
  const ch = await c.req('POST', '/api/characters', { card: { name: 'Iris Thorne', first_mes: 'Iris wipes the counter.' } });
  return (await c.req('POST', '/api/chats', { characterId: ch.json.id, campaign: 'none' })).json;
}

describe('secrets in the recap', () => {
  it('a secret scene memory is not part of the shared story so far', async () => {
    const chat = await plainChat();
    const ctx = c.built.ctx;
    const o = owner();
    const scope = scopeOf(chat);
    const anchor = { chatId: chat.id, messageId: null, swipeId: null };
    const base = { participants: [], witnesses: ['player'], locationId: null, gameTime: 0, importance: 1 as const };
    insertMemory(ctx, o, scope, anchor, 'consolidate', { ...base, kind: 'scene', text: 'Anala buried the stolen crown under the old oak.', secret: true });
    insertMemory(ctx, o, scope, anchor, 'consolidate', { ...base, kind: 'scene', text: 'Anala and Iris shared a drink at the bar.', witnesses: ['player', `char:${chat.characterId}`], secret: false });
    const scene = await recallForScene(ctx, o, getChat(ctx, o, chat.id), null, 'the bar', { chatCharacters: [chat.characterId], semantic: false });
    const recap = scene.summaries.map((s) => s.text);
    expect(recap).toContain('Anala and Iris shared a drink at the bar.');
    expect(recap.join(' ')).not.toContain('crown');
  });

  it('chats without the game mark a recalled secret with who shares it', async () => {
    const chat = await plainChat();
    const ctx = c.built.ctx;
    const o = owner();
    insertMemory(ctx, o, scopeOf(chat), { chatId: chat.id, messageId: null, swipeId: null }, 'user', {
      text: 'Anala hid the black iron key in her boot.',
      participants: [],
      witnesses: ['player'],
      locationId: null,
      gameTime: 0,
      importance: 2,
      secret: true,
    });
    await c.req('POST', `/api/chats/${chat.id}/messages`, { role: 'user', text: 'Where is the black iron key?' });
    const prompt = JSON.stringify((await c.req('POST', `/api/chats/${chat.id}/prompt/preview`, {})).json.parts);
    expect(prompt).toContain('Anala hid the black iron key in her boot.');
    expect(prompt).toContain('(secret — only Anala knows) Anala hid the black iron key');
  });
});
