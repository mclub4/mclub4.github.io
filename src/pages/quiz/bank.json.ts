import { bankJson } from '../../lib/quiz';
export const GET = async () => new Response(JSON.stringify(await bankJson()), { headers: { 'content-type': 'application/json; charset=utf-8' } });
